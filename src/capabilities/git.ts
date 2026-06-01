import { spawn } from "node:child_process";

export interface GitDiffOptions {
  cwd: string;
  /** Compare against this ref; defaults to staged changes (`--cached`). */
  ref?: string;
  staged?: boolean;
}

/** Thin git helpers. Kept separate so core/capabilities stay pure & testable. */
export async function gitNumstat(opts: GitDiffOptions): Promise<string> {
  const args = ["diff", "--numstat"];
  if (opts.staged) args.push("--cached");
  if (opts.ref) args.push(opts.ref);
  return run("git", args, opts.cwd);
}

export async function gitUnifiedDiff(opts: GitDiffOptions): Promise<string> {
  const args = ["diff"];
  if (opts.staged) args.push("--cached");
  if (opts.ref) args.push(opts.ref);
  return run("git", args, opts.cwd);
}

export async function gitCurrentBranch(cwd: string): Promise<string> {
  return (await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    await run("git", ["rev-parse", "--is-inside-work-tree"], cwd);
    return true;
  } catch {
    return false;
  }
}

export interface GitStatus {
  branch: string;
  staged: string[];
  unstaged: string[];
  untracked: string[];
  clean: boolean;
}

/** Parse `git status --porcelain --branch` into a clear, structured summary. */
export async function gitStatus(cwd: string): Promise<GitStatus> {
  const out = await run("git", ["status", "--porcelain", "--branch"], cwd);
  let branch = "";
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];
  for (const line of out.split("\n")) {
    if (line.length === 0) continue;
    if (line.startsWith("## ")) {
      branch = (line.slice(3).split("...")[0] ?? "").split(" ")[0] ?? "";
      continue;
    }
    const x = line[0] ?? " ";
    const y = line[1] ?? " ";
    let path = line.slice(3);
    if (x === "?" && y === "?") {
      untracked.push(path);
      continue;
    }
    // Renames are reported as "old -> new"; track the new path.
    const arrow = path.indexOf(" -> ");
    if (arrow !== -1) path = path.slice(arrow + 4);
    if (x !== " " && x !== "?") staged.push(path);
    if (y !== " " && y !== "?") unstaged.push(path);
  }
  const clean = staged.length === 0 && unstaged.length === 0 && untracked.length === 0;
  return { branch, staged, unstaged, untracked, clean };
}

/** Stage every change in the working tree (`git add -A`). */
export async function gitStageAll(cwd: string): Promise<void> {
  await run("git", ["add", "-A"], cwd);
}

/** Create a commit with the given message; returns git's stdout. */
export async function gitCommit(cwd: string, message: string): Promise<string> {
  return run("git", ["commit", "-m", message], cwd);
}

function run(cmd: string, args: string[], cwd: string): Promise<string> {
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
