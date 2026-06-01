#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { Command } from "commander";
import { draftCommit } from "../capabilities/commit.js";
import { gitCurrentBranch, gitNumstat, gitUnifiedDiff, isGitRepo } from "../capabilities/git.js";
import { intakePr } from "../capabilities/pr-intake.js";
import { reviewChanges } from "../capabilities/review.js";
import { validateStructure } from "../capabilities/validate-structure.js";
import { type LoadedConfig, defaultProviderId, loadConfig } from "../config.js";
import { MockProvider } from "../providers/mock.js";
import { ProviderRegistry } from "../providers/registry.js";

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
  .description("draft a commit message for staged changes")
  .option("--repo <dir>", "repository root", ".")
  .option("--diff-file <path>", "read unified diff from a file (offline mode)")
  .option("--numstat-file <path>", "read numstat from a file (offline mode)")
  .action(async (cmdOpts: { repo: string; diffFile?: string; numstatFile?: string }) => {
    const common = program.opts<CommonOpts>();
    const { loaded, registry, localAvailable } = await setup(common);
    const { numstat, unifiedDiff, branch } = await collectDiff(cmdOpts, "staged");
    const result = await draftCommit(
      { numstat, unifiedDiff, branch, localAvailable },
      loaded.config,
      registry,
    );
    process.stdout.write(`${result.message}\n`);
    process.stderr.write(meta("commit", result));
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
