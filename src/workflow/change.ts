import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AifluxConfig } from "../config.js";
import { isProtectedBranch } from "../core/policy.js";

export interface ChangeInput {
  repoDir: string;
  /** Kebab-case change id, e.g. `add-rate-limiter`. */
  name: string;
  title?: string;
  summary?: string;
  /** Capability spec deltas this change introduces (capability id -> requirement title). */
  capabilities?: string[];
}

export interface NewChangeResult {
  name: string;
  branch: string;
  /** Isolated worktree path, or null when worktree isolation was skipped. */
  worktreePath: string | null;
  changeDir: string;
  files: string[];
  dryRun: boolean;
  commands: string[];
}

export interface ChangeOptions {
  /** Create an isolated git worktree so the change never touches the main tree. */
  worktree?: boolean;
  /** Plan only: write nothing, run no git commands. */
  dryRun?: boolean;
  /** Base branch the eventual PR targets. */
  base?: string;
}

const BRANCH_PREFIX = "change/";

/**
 * Phase 1 (propose): scaffold an OpenSpec-style change in an **isolated** git
 * worktree + branch. Because the work lives on its own branch/worktree, the
 * change can be dropped (`dropChange`) without ever affecting the main codebase.
 */
export async function newChange(
  input: ChangeInput,
  config: AifluxConfig,
  opts: ChangeOptions = {},
): Promise<NewChangeResult> {
  const name = slug(input.name);
  const branch = `${BRANCH_PREFIX}${name}`;
  const dryRun = opts.dryRun ?? false;
  const useWorktree = opts.worktree ?? true;
  const commands: string[] = [];

  const current = (await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], input.repoDir)).trim();
  if (isProtectedBranch(current, config.gates) && !useWorktree) {
    throw new Error(
      `refusing to scaffold a change directly on protected branch '${current}'; use --worktree`,
    );
  }

  const worktreePath = useWorktree ? join(input.repoDir, ".aiflux", "worktrees", name) : null;
  const targetRoot = worktreePath ?? input.repoDir;
  const changeDir = join(targetRoot, "openspec", "changes", name);

  if (useWorktree) {
    commands.push(`git worktree add -b ${branch} ${worktreePath}`);
    if (!dryRun) {
      if (existsSync(worktreePath ?? "")) {
        throw new Error(`worktree already exists: ${worktreePath}`);
      }
      await exec("git", ["worktree", "add", "-b", branch, worktreePath ?? ""], input.repoDir);
    }
  } else {
    commands.push(`git checkout -b ${branch}`);
    if (!dryRun) await exec("git", ["checkout", "-b", branch], input.repoDir);
  }

  const files = scaffoldFiles(input, name, opts.base ?? "main");
  if (!dryRun) {
    await mkdir(join(changeDir, "specs"), { recursive: true });
    for (const f of files) {
      await writeFile(join(changeDir, f.path), f.content, "utf8");
    }
  }

  return {
    name,
    branch,
    worktreePath,
    changeDir,
    files: files.map((f) => f.path),
    dryRun,
    commands,
  };
}

/**
 * Drop a change with no trace on the main codebase: remove its worktree and
 * delete its branch. This is the safety guarantee behind the whole workflow.
 */
export async function dropChange(
  input: Pick<ChangeInput, "repoDir" | "name">,
  opts: { dryRun?: boolean; force?: boolean } = {},
): Promise<{ branch: string; commands: string[]; dryRun: boolean }> {
  const name = slug(input.name);
  const branch = `${BRANCH_PREFIX}${name}`;
  const worktreePath = join(input.repoDir, ".aiflux", "worktrees", name);
  const dryRun = opts.dryRun ?? false;
  const commands = [
    `git worktree remove ${opts.force ? "--force " : ""}${worktreePath}`,
    `git branch -D ${branch}`,
  ];
  if (!dryRun) {
    if (existsSync(worktreePath)) {
      const args = ["worktree", "remove", worktreePath];
      if (opts.force) args.push("--force");
      await exec("git", args, input.repoDir);
    }
    try {
      await exec("git", ["branch", "-D", branch], input.repoDir);
    } catch {
      // branch may already be gone
    }
  }
  return { branch, commands, dryRun };
}

/**
 * Phase 3 (PR): open a pull request from the change branch via `gh`. Gated and
 * dry-run by default so changes never auto-merge into protected branches.
 */
export async function createChangePr(
  input: ChangeInput,
  config: AifluxConfig,
  opts: { dryRun?: boolean; base?: string } = {},
): Promise<{ command: string; dryRun: boolean; base: string; branch: string }> {
  const name = slug(input.name);
  const branch = `${BRANCH_PREFIX}${name}`;
  const base = opts.base ?? "main";
  const dryRun = opts.dryRun ?? true;
  const title = input.title ?? `Change: ${name}`;
  const body = input.summary ?? `OpenSpec change '${name}'.`;
  const command = `gh pr create --base ${base} --head ${branch} --title ${JSON.stringify(title)} --body ${JSON.stringify(body)}`;

  if (config.tools.deny.includes("gh") || config.tools.deny.includes("gh pr create")) {
    throw new Error("`gh` is denied by tools policy; cannot open PR");
  }
  if (!dryRun) {
    const cwd = join(input.repoDir, ".aiflux", "worktrees", name);
    const root = existsSync(cwd) ? cwd : input.repoDir;
    await exec(
      "gh",
      ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body],
      root,
    );
  }
  return { command, dryRun, base, branch };
}

export interface ChangeTask {
  done: boolean;
  text: string;
}

export interface ApplyChangeResult {
  name: string;
  /** Directory holding the change artifacts (worktree-aware). */
  changeDir: string;
  /** Root the change lives under (worktree path or repoDir). */
  root: string;
  total: number;
  complete: number;
  remaining: number;
  tasks: ChangeTask[];
  state: "blocked" | "in_progress" | "all_done";
}

/**
 * Phase 2 (apply): report task progress for a change. Worktree-aware so it reads
 * the isolated copy when one exists. The CLI pairs this with `arch check` to gate
 * the change before a PR.
 */
export async function applyChange(
  input: Pick<ChangeInput, "repoDir" | "name">,
): Promise<ApplyChangeResult> {
  const name = slug(input.name);
  const root = changeRoot(input.repoDir, name);
  const changeDir = join(root, "openspec", "changes", name);
  const tasksPath = join(changeDir, "tasks.md");
  if (!existsSync(tasksPath)) {
    return {
      name,
      changeDir,
      root,
      total: 0,
      complete: 0,
      remaining: 0,
      tasks: [],
      state: "blocked",
    };
  }
  const tasks = parseTasks(await readFile(tasksPath, "utf8"));
  const complete = tasks.filter((t) => t.done).length;
  const total = tasks.length;
  const remaining = total - complete;
  const state = total === 0 ? "blocked" : remaining === 0 ? "all_done" : "in_progress";
  return { name, changeDir, root, total, complete, remaining, tasks, state };
}

export interface ArchiveChangeResult {
  name: string;
  from: string;
  to: string;
  archived: boolean;
  dryRun: boolean;
}

/**
 * Phase 4 (archive): move a completed change into `openspec/changes/archive/<name>`.
 * Operates in the same root the change lives in (worktree or main).
 */
export async function archiveChange(
  input: Pick<ChangeInput, "repoDir" | "name">,
  opts: { dryRun?: boolean } = {},
): Promise<ArchiveChangeResult> {
  const name = slug(input.name);
  const root = changeRoot(input.repoDir, name);
  const from = join(root, "openspec", "changes", name);
  const to = join(root, "openspec", "changes", "archive", name);
  const dryRun = opts.dryRun ?? false;
  if (!existsSync(from)) throw new Error(`change not found: ${from}`);
  if (!dryRun) {
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
  }
  return { name, from, to, archived: !dryRun, dryRun };
}

function changeRoot(repoDir: string, name: string): string {
  const worktreePath = join(repoDir, ".aiflux", "worktrees", name);
  return existsSync(worktreePath) ? worktreePath : repoDir;
}

function parseTasks(md: string): ChangeTask[] {
  const out: ChangeTask[] = [];
  for (const line of md.split("\n")) {
    const m = /^\s*-\s*\[([ xX])\]\s+(.*)$/.exec(line);
    if (m?.[2] !== undefined)
      out.push({ done: (m[1] ?? " ").toLowerCase() === "x", text: m[2].trim() });
  }
  return out;
}

interface ScaffoldFile {
  path: string;
  content: string;
}

function scaffoldFiles(input: ChangeInput, name: string, base: string): ScaffoldFile[] {
  const title = input.title ?? name;
  const summary = input.summary ?? "_Describe the motivation and outcome._";
  const proposal = [
    `# Change: ${title}`,
    "",
    "## Why",
    "",
    summary,
    "",
    "## What changes",
    "",
    "- [ ] Describe the concrete changes",
    "",
    `## Target base: \`${base}\``,
    "",
  ].join("\n");

  const design = [
    `# Design: ${title}`,
    "",
    "## Context",
    "",
    "_What constraints, prior art, and decisions shaped this change._",
    "",
    "## Decision",
    "",
    "_The chosen approach._",
    "",
    "## Risks",
    "",
    "- _List risks the deterministic arch-check and review gates should watch._",
    "",
  ].join("\n");

  const tasks = [
    `# Tasks: ${title}`,
    "",
    "- [ ] 1. Implement the change",
    "- [ ] 2. Update affected STRUCTURE.md docs (scaffold + enrich)",
    "- [ ] 3. Run `aiflux arch check` and resolve findings",
    "- [ ] 4. Open PR via `aiflux change pr`",
    "",
  ].join("\n");

  const files: ScaffoldFile[] = [
    { path: "proposal.md", content: proposal },
    { path: "design.md", content: design },
    { path: "tasks.md", content: tasks },
  ];

  for (const cap of input.capabilities ?? []) {
    const capId = slug(cap);
    files.push({
      path: join("specs", `${capId}.md`),
      content: [
        `# Spec delta: ${capId}`,
        "",
        "## ADDED Requirements",
        "",
        `### Requirement: ${cap}`,
        "",
        "The system SHALL ...",
        "",
        "#### Scenario: happy path",
        "",
        "- **WHEN** ...",
        "- **THEN** ...",
        "",
      ].join("\n"),
    });
  }

  return files;
}

function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function exec(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(" ")} exited ${code}: ${err.trim()}`));
    });
  });
}
