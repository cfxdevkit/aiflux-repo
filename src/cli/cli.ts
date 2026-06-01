#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Command } from "commander";
import { createAifluxExtension } from "../agent/pi-extension.js";
import { planPiProviders } from "../agent/pi-providers.js";
import { checkArch } from "../capabilities/arch.js";
import { draftCommit } from "../capabilities/commit.js";
import {
  type GitStatus,
  gitCommit,
  gitCurrentBranch,
  gitNumstat,
  gitStageAll,
  gitStatus,
  gitUnifiedDiff,
  isGitRepo,
} from "../capabilities/git.js";
import {
  classifyPr,
  formatPrDigest,
  formatPrQueue,
  listOpenPrs,
} from "../capabilities/pr-ingest.js";
import { intakePr } from "../capabilities/pr-intake.js";
import { reviewChanges } from "../capabilities/review.js";
import {
  enrichStructureDoc,
  scaffoldStructureDoc,
  validateStructureDoc,
} from "../capabilities/structure-doc.js";
import { validateStructure } from "../capabilities/validate-structure.js";
import { type LoadedConfig, defaultProviderId, loadConfig } from "../config.js";
import { createMemoryStore } from "../memory/store.js";
import { MockProvider } from "../providers/mock.js";
import { ProviderRegistry } from "../providers/registry.js";
import {
  applyChange,
  archiveChange,
  createChangePr,
  dropChange,
  newChange,
} from "../workflow/change.js";

interface CommonOpts {
  config: string;
  provider?: string;
}

async function setup(opts: CommonOpts): Promise<{
  loaded: LoadedConfig;
  registry: ProviderRegistry;
  localAvailable: boolean;
}> {
  const loaded = await loadConfig(opts.config);
  const registry = new ProviderRegistry(loaded.config);
  // `--provider mock` forces every tier onto the offline provider.
  if (opts.provider === "mock") {
    const mock = new MockProvider();
    for (const id of Object.keys(loaded.config.providers)) registry.set(id, mock);
  }
  const localAvailable = opts.provider === "mock" ? true : await probeLocal(loaded, registry);
  return { loaded, registry, localAvailable };
}

async function probeLocal(loaded: LoadedConfig, registry: ProviderRegistry): Promise<boolean> {
  try {
    return await registry.get(defaultProviderId(loaded.config)).health();
  } catch {
    return false;
  }
}

const program = new Command();
program
  .name("aiflux")
  .description("Local-first, low-token repository management agent")
  .option("-c, --config <path>", "config file", "aiflux.config.json")
  .option("-p, --provider <id>", "force a provider (e.g. mock)");

program
  .command("validate")
  .argument("<what>", "subject to validate (only `structure` supported)")
  .option("--repo <dir>", "repository root", ".")
  .option("--specs <dir>", "override specs directory")
  .option("--json", "emit JSON")
  .action(async (what: string, cmdOpts: { repo: string; specs?: string; json?: boolean }) => {
    if (what !== "structure") fail(`unknown validate subject: ${what}`);
    const { loaded } = await setup(program.opts<CommonOpts>());
    const report = await validateStructure(
      { repoDir: cmdOpts.repo, specsDir: cmdOpts.specs },
      loaded,
    );
    if (cmdOpts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return;
    }
    printReport(report);
    if (report.violations.length > 0) process.exitCode = 1;
  });

program
  .command("commit")
  .description("draft a commit message for staged changes (optionally create the commit)")
  .option("--repo <dir>", "repository root", ".")
  .option("--all", "stage all changes first (git add -A)")
  .option("--commit", "actually create the commit (default: dry-run, just prints the message)")
  .option("--diff-file <path>", "read unified diff from a file (offline mode)")
  .option("--numstat-file <path>", "read numstat from a file (offline mode)")
  .action(
    async (cmdOpts: {
      repo: string;
      all?: boolean;
      commit?: boolean;
      diffFile?: string;
      numstatFile?: string;
    }) => {
      const common = program.opts<CommonOpts>();
      const { loaded, registry, localAvailable } = await setup(common);

      // Offline file mode: pure draft from supplied diffs, no git interaction.
      if (cmdOpts.diffFile || cmdOpts.numstatFile) {
        const { numstat, unifiedDiff, branch } = await collectDiff(cmdOpts, "staged");
        const result = await draftCommit(
          { numstat, unifiedDiff, branch, localAvailable },
          loaded.config,
          registry,
        );
        process.stdout.write(`${result.message}\n`);
        process.stderr.write(meta("commit", result));
        return;
      }

      const cwd = cmdOpts.repo;
      if (!(await isGitRepo(cwd))) fail(`not a git repo: ${cwd} (use --diff-file/--numstat-file)`);
      if (cmdOpts.all) await gitStageAll(cwd);

      const status = await gitStatus(cwd);
      printStatus(status);

      if (status.staged.length === 0) {
        process.stderr.write(
          status.clean
            ? "\nNothing to commit — working tree is clean.\n"
            : "\nNothing staged. Stage changes with `git add <path>` or rerun with `--all`, then commit.\n",
        );
        process.exitCode = 1;
        return;
      }

      const numstat = await gitNumstat({ cwd, staged: true });
      const unifiedDiff = await gitUnifiedDiff({ cwd, staged: true });
      const branch = status.branch || (await gitCurrentBranch(cwd).catch(() => undefined));
      const result = await draftCommit(
        { numstat, unifiedDiff, branch, localAvailable },
        loaded.config,
        registry,
      );

      process.stdout.write(`\nProposed commit message:\n  ${result.message}\n`);
      process.stderr.write(meta("commit", result));

      if (cmdOpts.commit) {
        if (result.message.trim().length === 0) fail("refusing to commit an empty message");
        const out = await gitCommit(cwd, result.message);
        process.stdout.write(`\n✓ Committed on ${branch ?? "HEAD"}.\n${out.trim()}\n`);
      } else {
        process.stdout.write(
          `\nDry-run — no commit created. Re-run with --commit, or:\n  git commit -m ${shellQuote(result.message)}\n`,
        );
      }
    },
  );

program
  .command("status")
  .description("show a clear summary of the working tree (staged / unstaged / untracked)")
  .option("--repo <dir>", "repository root", ".")
  .option("--json", "emit JSON")
  .action(async (cmdOpts: { repo: string; json?: boolean }) => {
    const cwd = cmdOpts.repo;
    if (!(await isGitRepo(cwd))) fail(`not a git repo: ${cwd}`);
    const status = await gitStatus(cwd);
    if (cmdOpts.json) {
      process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      return;
    }
    printStatus(status);
  });

program
  .command("chat")
  .description("launch the pi agent harness exposing the full structured workflow")
  .option("--repo <dir>", "repository root the harness operates on", ".")
  .option("--model <pattern>", "override the boot model (supports provider/id)")
  .option("--print <prompt>", "single-shot: send one prompt, print the reply, and exit")
  .option("--json", "with --print, emit JSON")
  .action(async (cmdOpts: { repo: string; model?: string; print?: string; json?: boolean }) => {
    const common = program.opts<CommonOpts>();
    const { loaded, registry, localAvailable } = await setup(common);

    // The model never decides structure: capabilities are exposed to pi as
    // deterministic tools and slash commands; the harness only narrates.
    const repo = resolve(cmdOpts.repo);
    const memory = await createMemoryStore(loaded);
    const factory = createAifluxExtension({
      loaded,
      registry,
      repo,
      localAvailable,
      memory,
      memoryEnabled: loaded.config.memory?.enabled ?? false,
    });

    const plan = planPiProviders(loaded.config);
    const bootModel =
      cmdOpts.model ??
      (plan.defaultProvider && plan.defaultModelId
        ? `${plan.defaultProvider}/${plan.defaultModelId}`
        : plan.defaultModelId);

    const piArgs: string[] = [];
    if (bootModel) piArgs.push("--model", bootModel);
    if (cmdOpts.print !== undefined) {
      piArgs.push("--print");
      if (cmdOpts.json) piArgs.push("--mode", "json");
      piArgs.push(cmdOpts.print);
    }

    // pi reads the working tree (file tools, AGENTS.md) from cwd.
    if (repo !== process.cwd()) process.chdir(repo);

    const { main } = await import("@earendil-works/pi-coding-agent");
    await main(piArgs, { extensionFactories: [factory] });
  });

program
  .command("review")
  .description("review changes against a base ref")
  .option("--repo <dir>", "repository root", ".")
  .option("--ref <ref>", "base ref to diff against")
  .option("--diff-file <path>", "read unified diff from a file (offline mode)")
  .option("--numstat-file <path>", "read numstat from a file (offline mode)")
  .action(
    async (cmdOpts: {
      repo: string;
      ref?: string;
      diffFile?: string;
      numstatFile?: string;
    }) => {
      const common = program.opts<CommonOpts>();
      const { loaded, registry, localAvailable } = await setup(common);
      const { numstat, unifiedDiff, branch } = await collectDiff(cmdOpts, cmdOpts.ref ?? "ref");
      const result = await reviewChanges(
        { numstat, unifiedDiff, branch, localAvailable },
        loaded.config,
        registry,
      );
      process.stdout.write(`${result.review}\n`);
      process.stderr.write(meta("review", result));
    },
  );

const pr = program.command("pr").description("pull request workflows");
pr.command("triage")
  .requiredOption("--title <title>", "PR title")
  .option("--body <body>", "PR body")
  .option("--diff-file <path>", "unified diff file")
  .option("--numstat-file <path>", "numstat file")
  .action(
    async (cmdOpts: {
      title: string;
      body?: string;
      diffFile?: string;
      numstatFile?: string;
    }) => {
      const common = program.opts<CommonOpts>();
      const { loaded, registry, localAvailable } = await setup(common);
      const numstat = cmdOpts.numstatFile ? await readFile(cmdOpts.numstatFile, "utf8") : undefined;
      const unifiedDiff = cmdOpts.diffFile ? await readFile(cmdOpts.diffFile, "utf8") : undefined;
      const result = await intakePr(
        { title: cmdOpts.title, body: cmdOpts.body, numstat, unifiedDiff, localAvailable },
        loaded.config,
        registry,
      );
      process.stdout.write(`${result.classification}\n\n${result.plan}\n`);
      process.stderr.write(meta("pr-intake", result));
    },
  );

pr.command("list")
  .description("list and heuristically classify open PRs (deterministic, no model)")
  .option("--repo <dir>", "repository root", ".")
  .option("--limit <n>", "max PRs", "30")
  .option("--digest", "grouped daily-digest view")
  .option("--json", "emit JSON")
  .action(async (cmdOpts: { repo: string; limit: string; digest?: boolean; json?: boolean }) => {
    const common = program.opts<CommonOpts>();
    const { loaded } = await setup(common);
    const prs = await listOpenPrs({
      repoDir: cmdOpts.repo,
      limit: Number(cmdOpts.limit) || 30,
      config: loaded.config,
    });
    const classified = prs.map((p) => classifyPr(p, loaded.config.gates));
    if (cmdOpts.json) {
      process.stdout.write(`${JSON.stringify(classified, null, 2)}\n`);
      return;
    }
    const text = cmdOpts.digest ? formatPrDigest(classified) : formatPrQueue(classified);
    process.stdout.write(`${text}\n`);
  });

const arch = program.command("arch").description("deterministic architecture checks");
arch
  .command("check")
  .description("run deterministic tier/layout architecture checks")
  .option("--repo <dir>", "repository root", ".")
  .option("--arch-config <path>", "arch rules file")
  .option("--narrate", "ask a model to summarise findings")
  .option("--json", "emit JSON")
  .action(
    async (cmdOpts: { repo: string; archConfig?: string; narrate?: boolean; json?: boolean }) => {
      const common = program.opts<CommonOpts>();
      const { loaded, registry, localAvailable } = await setup(common);
      const out = await checkArch(
        {
          repoDir: cmdOpts.repo,
          archConfig: cmdOpts.archConfig,
          narrate: cmdOpts.narrate,
          localAvailable,
        },
        loaded,
        registry,
      );
      if (cmdOpts.json) {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        printArch(out.report);
        if (out.narrative) process.stdout.write(`\n${out.narrative}\n`);
      }
      if (out.report.status === "error") process.exitCode = 1;
    },
  );

const structure = program.command("structure").description("structure documentation workflows");
structure
  .command("scaffold")
  .description("generate the deterministic STRUCTURE.md skeleton for a package")
  .requiredOption("--package <dir>", "package root relative to repo")
  .option("--repo <dir>", "repository root", ".")
  .option("--write", "write the file to disk (default: print to stdout)")
  .action(async (cmdOpts: { package: string; repo: string; write?: boolean }) => {
    const { loaded } = await setup(program.opts<CommonOpts>());
    const res = await scaffoldStructureDoc(
      { repoDir: cmdOpts.repo, packageDir: cmdOpts.package },
      loaded,
    );
    if (cmdOpts.write) {
      await writeFile(res.docPath, res.content, "utf8");
      process.stderr.write(`[aiflux] wrote ${res.docPath} (hash=${res.treeHash})\n`);
    } else {
      process.stdout.write(res.content);
    }
  });

structure
  .command("enrich")
  .description("ask the local model to enrich a package's STRUCTURE.md prose")
  .requiredOption("--package <dir>", "package root relative to repo")
  .option("--repo <dir>", "repository root", ".")
  .option("--write", "write the enriched file to disk")
  .action(async (cmdOpts: { package: string; repo: string; write?: boolean }) => {
    const common = program.opts<CommonOpts>();
    const { loaded, registry, localAvailable } = await setup(common);
    const res = await enrichStructureDoc(
      { repoDir: cmdOpts.repo, packageDir: cmdOpts.package, localAvailable },
      loaded,
      registry,
    );
    if (cmdOpts.write && res.enriched) await writeFile(res.docPath, res.content, "utf8");
    if (!res.enriched) {
      process.stderr.write(`[aiflux] enrichment rejected: ${res.rejection}\n`);
      process.stdout.write(res.content);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(res.content);
    process.stderr.write(
      `[aiflux] enrich tier=${res.tier ?? "none"} provider=${res.provider} model=${res.model}\n`,
    );
  });

structure
  .command("validate")
  .description("detect drift / validate enriched STRUCTURE.md against the tree")
  .requiredOption("--package <dir>", "package root relative to repo")
  .option("--repo <dir>", "repository root", ".")
  .option("--llm", "also run an LLM consistency check")
  .option("--json", "emit JSON")
  .action(async (cmdOpts: { package: string; repo: string; llm?: boolean; json?: boolean }) => {
    const common = program.opts<CommonOpts>();
    const { loaded, registry, localAvailable } = await setup(common);
    const res = await validateStructureDoc(
      { repoDir: cmdOpts.repo, packageDir: cmdOpts.package, localAvailable },
      loaded,
      cmdOpts.llm ? registry : undefined,
    );
    if (cmdOpts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Structure doc: ${res.exists ? "" : "missing · "}${res.drifted ? "DRIFTED" : "up-to-date"} · ` +
          `status=${res.status ?? "none"} · ${res.reason}\n`,
      );
      if (res.llm) {
        process.stdout.write(`LLM: ${res.llm.valid ? "valid" : "INVALID"}\n`);
        for (const i of res.llm.issues) process.stdout.write(`  [${i.severity}] ${i.message}\n`);
      }
    }
    if (res.drifted) process.exitCode = 1;
  });

const change = program.command("change").description("isolated, drop-safe change workflow");
change
  .command("new")
  .description("scaffold an OpenSpec change in an isolated worktree + branch")
  .requiredOption("--name <name>", "kebab-case change id")
  .option("--repo <dir>", "repository root", ".")
  .option("--title <title>", "human title")
  .option("--summary <text>", "why this change")
  .option("--capability <id...>", "capability spec deltas to scaffold")
  .option("--no-worktree", "use a branch in the current tree instead of a worktree")
  .option("--dry-run", "plan only; write nothing")
  .option("--base <branch>", "target base branch", "main")
  .action(
    async (cmdOpts: {
      name: string;
      repo: string;
      title?: string;
      summary?: string;
      capability?: string[];
      worktree?: boolean;
      dryRun?: boolean;
      base: string;
    }) => {
      const { loaded } = await setup(program.opts<CommonOpts>());
      const res = await newChange(
        {
          repoDir: cmdOpts.repo,
          name: cmdOpts.name,
          title: cmdOpts.title,
          summary: cmdOpts.summary,
          capabilities: cmdOpts.capability,
        },
        loaded.config,
        { worktree: cmdOpts.worktree, dryRun: cmdOpts.dryRun, base: cmdOpts.base },
      );
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    },
  );

change
  .command("apply")
  .description("phase 2: report task progress for a change (worktree-aware)")
  .requiredOption("--name <name>", "change id")
  .option("--repo <dir>", "repository root", ".")
  .option("--json", "emit JSON")
  .action(async (cmdOpts: { name: string; repo: string; json?: boolean }) => {
    await setup(program.opts<CommonOpts>());
    const res = await applyChange({ repoDir: cmdOpts.repo, name: cmdOpts.name });
    if (cmdOpts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Change ${res.name}: ${res.state} · ${res.complete}/${res.total} tasks done\n`,
      );
      for (const t of res.tasks) process.stdout.write(`  [${t.done ? "x" : " "}] ${t.text}\n`);
    }
    if (res.state === "blocked") process.exitCode = 1;
  });

change
  .command("archive")
  .description("phase 4: move a completed change into openspec/changes/archive")
  .requiredOption("--name <name>", "change id")
  .option("--repo <dir>", "repository root", ".")
  .option("--dry-run", "plan only")
  .action(async (cmdOpts: { name: string; repo: string; dryRun?: boolean }) => {
    await setup(program.opts<CommonOpts>());
    const res = await archiveChange(
      { repoDir: cmdOpts.repo, name: cmdOpts.name },
      { dryRun: cmdOpts.dryRun },
    );
    process.stdout.write(`${res.dryRun ? "[dry-run] " : ""}archive ${res.from} -> ${res.to}\n`);
  });

change
  .command("pr")
  .description("open a PR from the change branch (gated, dry-run by default)")
  .requiredOption("--name <name>", "change id")
  .option("--repo <dir>", "repository root", ".")
  .option("--title <title>", "PR title")
  .option("--summary <text>", "PR body")
  .option("--base <branch>", "target base branch", "main")
  .option("--execute", "actually run gh (otherwise prints the command)")
  .action(
    async (cmdOpts: {
      name: string;
      repo: string;
      title?: string;
      summary?: string;
      base: string;
      execute?: boolean;
    }) => {
      const { loaded } = await setup(program.opts<CommonOpts>());
      const res = await createChangePr(
        {
          repoDir: cmdOpts.repo,
          name: cmdOpts.name,
          title: cmdOpts.title,
          summary: cmdOpts.summary,
        },
        loaded.config,
        { dryRun: !cmdOpts.execute, base: cmdOpts.base },
      );
      process.stdout.write(`${res.dryRun ? "[dry-run] " : ""}${res.command}\n`);
    },
  );

change
  .command("drop")
  .description("discard a change worktree + branch (no effect on main codebase)")
  .requiredOption("--name <name>", "change id")
  .option("--repo <dir>", "repository root", ".")
  .option("--force", "force-remove a dirty worktree")
  .option("--dry-run", "plan only")
  .action(async (cmdOpts: { name: string; repo: string; force?: boolean; dryRun?: boolean }) => {
    await setup(program.opts<CommonOpts>());
    const res = await dropChange(
      { repoDir: cmdOpts.repo, name: cmdOpts.name },
      { force: cmdOpts.force, dryRun: cmdOpts.dryRun },
    );
    for (const c of res.commands) process.stdout.write(`${res.dryRun ? "[dry-run] " : ""}${c}\n`);
  });

program
  .command("models")
  .description("list models for a provider")
  .option("--id <id>", "provider id (defaults to the default provider)")
  .action(async (cmdOpts: { id?: string }) => {
    const common = program.opts<CommonOpts>();
    const { loaded, registry } = await setup(common);
    const id = cmdOpts.id ?? defaultProviderId(loaded.config);
    const provider = registry.get(id);
    const models = await provider.listModels();
    for (const m of models) process.stdout.write(`${m.id}\n`);
    if (models.length === 0) process.stderr.write(`(no models reported by ${id})\n`);
  });

async function collectDiff(
  cmdOpts: { repo?: string; ref?: string; diffFile?: string; numstatFile?: string },
  mode: string,
): Promise<{ numstat: string; unifiedDiff: string; branch?: string }> {
  if (cmdOpts.diffFile || cmdOpts.numstatFile) {
    const unifiedDiff = cmdOpts.diffFile ? await readFile(cmdOpts.diffFile, "utf8") : "";
    const numstat = cmdOpts.numstatFile ? await readFile(cmdOpts.numstatFile, "utf8") : "";
    return { numstat, unifiedDiff };
  }
  const cwd = cmdOpts.repo ?? ".";
  if (!(await isGitRepo(cwd))) fail(`not a git repo: ${cwd} (use --diff-file/--numstat-file)`);
  const staged = mode === "staged";
  const ref = staged ? undefined : cmdOpts.ref;
  const numstat = await gitNumstat({ cwd, staged, ref });
  const unifiedDiff = await gitUnifiedDiff({ cwd, staged, ref });
  const branch = await gitCurrentBranch(cwd).catch(() => undefined);
  return { numstat, unifiedDiff, branch };
}

function meta(
  action: string,
  r: { tier: string | null; provider: string; model: string; escalatedBy: string[] },
): string {
  const esc = r.escalatedBy.length ? ` escalated_by=${r.escalatedBy.join(",")}` : "";
  return `[aiflux] ${action} tier=${r.tier ?? "none"} provider=${r.provider} model=${r.model}${esc}\n`;
}

function printStatus(s: GitStatus): void {
  process.stdout.write(`On branch ${s.branch || "(unknown)"}\n`);
  if (s.clean) {
    process.stdout.write("Working tree clean. ✓\n");
    return;
  }
  const section = (label: string, files: string[]): void => {
    if (files.length === 0) return;
    process.stdout.write(`\n${label} (${files.length}):\n`);
    for (const f of files) process.stdout.write(`  ${f}\n`);
  };
  section("Staged", s.staged);
  section("Not staged", s.unstaged);
  section("Untracked", s.untracked);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function printArch(report: import("../core/arch-check.js").ArchReport): void {
  process.stdout.write(
    `Arch: ${report.status} · lifecycle=${report.lifecycle} · ${report.packageCount} packages · ` +
      `${report.findings.length} findings · risk=${report.riskScore.toFixed(2)}\n`,
  );
  for (const f of report.findings) {
    process.stdout.write(`  [${f.severity}] ${f.rule} @ ${f.path}: ${f.issue}\n`);
  }
}

function printReport(report: import("../core/structure-oracle.js").StructureReport): void {
  const { stats } = report;
  process.stdout.write(
    `Structure: ${stats.matched}/${stats.requirements} requirements aligned · ` +
      `${stats.packages} packages · ${stats.files} files · risk=${report.riskScore.toFixed(2)}\n`,
  );
  if (report.violations.length === 0) {
    process.stdout.write("No violations. ✓\n");
  } else {
    process.stdout.write(`\nViolations (${report.violations.length}):\n`);
    for (const v of report.violations) {
      process.stdout.write(`  [${v.kind}] ${v.requirement}\n    ${v.detail}\n`);
    }
  }
  if (report.docsGaps.length) process.stdout.write(`\nDocs gaps: ${report.docsGaps.join(", ")}\n`);
  if (report.testGaps.length) {
    process.stdout.write(`\nTest gaps:\n${report.testGaps.map((t) => `  ${t}`).join("\n")}\n`);
  }
}

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(2);
}

program.parseAsync(process.argv).catch((err: unknown) => {
  process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
