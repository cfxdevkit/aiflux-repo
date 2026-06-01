import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { checkArch } from "../capabilities/arch.js";
import type { CommitResult } from "../capabilities/commit.js";
import { draftCommit } from "../capabilities/commit.js";
import type { GitStatus } from "../capabilities/git.js";
import { gitNumstat, gitStatus, gitUnifiedDiff, isGitRepo } from "../capabilities/git.js";
import type { ReviewResult } from "../capabilities/review.js";
import { reviewChanges } from "../capabilities/review.js";
import { validateStructure } from "../capabilities/validate-structure.js";
import type { LoadedConfig } from "../config.js";
import type { ArchReport } from "../core/arch-check.js";
import type { StructureReport } from "../core/structure-oracle.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { planPiProviders } from "./pi-providers.js";

/** Everything the extension needs to reach the deterministic aiflux capabilities. */
export interface AifluxExtensionDeps {
  loaded: LoadedConfig;
  registry: ProviderRegistry;
  /** Repository root the capabilities operate on. */
  repo: string;
  localAvailable: boolean;
}

const REPORT_CUSTOM_TYPE = "aiflux.report";

// --- deterministic capability runners (model never decides structure) -------

async function runStatus(deps: AifluxExtensionDeps): Promise<string> {
  if (!(await isGitRepo(deps.repo))) return `not a git repo: ${deps.repo}`;
  return formatStatus(await gitStatus(deps.repo));
}

async function runValidate(deps: AifluxExtensionDeps): Promise<string> {
  const report = await validateStructure({ repoDir: deps.repo }, deps.loaded);
  return formatStructure(report);
}

async function runArch(deps: AifluxExtensionDeps): Promise<string> {
  const out = await checkArch(
    { repoDir: deps.repo, localAvailable: deps.localAvailable },
    deps.loaded,
  );
  return formatArch(out.report);
}

async function runCommit(deps: AifluxExtensionDeps): Promise<string> {
  if (!(await isGitRepo(deps.repo))) return `not a git repo: ${deps.repo}`;
  const status = await gitStatus(deps.repo);
  if (status.staged.length === 0) {
    return "Nothing staged — stage changes first (git add), then draft a commit.";
  }
  const numstat = await gitNumstat({ cwd: deps.repo, staged: true });
  const unifiedDiff = await gitUnifiedDiff({ cwd: deps.repo, staged: true });
  const result = await draftCommit(
    { numstat, unifiedDiff, branch: status.branch, localAvailable: deps.localAvailable },
    deps.loaded.config,
    deps.registry,
  );
  return formatCommit(result);
}

async function runReview(deps: AifluxExtensionDeps): Promise<string> {
  if (!(await isGitRepo(deps.repo))) return `not a git repo: ${deps.repo}`;
  const status = await gitStatus(deps.repo);
  if (status.staged.length === 0) {
    return "Nothing staged — stage changes first (git add), then request a review.";
  }
  const numstat = await gitNumstat({ cwd: deps.repo, staged: true });
  const unifiedDiff = await gitUnifiedDiff({ cwd: deps.repo, staged: true });
  const result = await reviewChanges(
    { numstat, unifiedDiff, branch: status.branch, localAvailable: deps.localAvailable },
    deps.loaded.config,
    deps.registry,
  );
  return formatReview(result);
}

// --- pure formatters (shared by tools + slash commands) ---------------------

export function formatStatus(s: GitStatus): string {
  const lines = [`branch: ${s.branch || "(detached)"}`];
  if (s.clean) {
    lines.push("clean working tree ✓");
  } else {
    if (s.staged.length) lines.push(`staged (${s.staged.length}): ${s.staged.join(", ")}`);
    if (s.unstaged.length) lines.push(`unstaged (${s.unstaged.length}): ${s.unstaged.join(", ")}`);
    if (s.untracked.length) {
      lines.push(`untracked (${s.untracked.length}): ${s.untracked.join(", ")}`);
    }
  }
  return lines.join("\n");
}

export function formatStructure(report: StructureReport): string {
  const { stats } = report;
  const lines = [
    `Structure: ${stats.matched}/${stats.requirements} requirements aligned · ` +
      `${stats.packages} packages · ${stats.files} files · risk=${report.riskScore.toFixed(2)}`,
  ];
  if (report.violations.length === 0) {
    lines.push("No violations. ✓");
  } else {
    lines.push(`\nViolations (${report.violations.length}):`);
    for (const v of report.violations)
      lines.push(`  [${v.kind}] ${v.requirement}\n    ${v.detail}`);
  }
  if (report.docsGaps.length) lines.push(`\nDocs gaps: ${report.docsGaps.join(", ")}`);
  if (report.testGaps.length) {
    lines.push(`\nTest gaps:\n${report.testGaps.map((t) => `  ${t}`).join("\n")}`);
  }
  return lines.join("\n");
}

export function formatArch(report: ArchReport): string {
  const lines = [
    `Arch: ${report.status} · lifecycle=${report.lifecycle} · ${report.packageCount} packages · ` +
      `${report.findings.length} findings · risk=${report.riskScore.toFixed(2)}`,
  ];
  for (const f of report.findings)
    lines.push(`  [${f.severity}] ${f.rule} @ ${f.path}: ${f.issue}`);
  return lines.join("\n");
}

export function formatCommit(result: CommitResult): string {
  return `Proposed commit message:\n  ${result.message}`;
}

export function formatReview(result: ReviewResult): string {
  return result.review;
}

// --- pi surfaces: tools (LLM-callable) + commands (direct) ------------------

interface CapabilitySpec {
  /** Tool name (snake_case) and slash-command name (kebab/lower). */
  tool: string;
  command: string;
  label: string;
  description: string;
  run: (deps: AifluxExtensionDeps) => Promise<string>;
}

const CAPABILITIES: CapabilitySpec[] = [
  {
    tool: "aiflux_status",
    command: "status",
    label: "Working tree status",
    description: "Summarize the git working tree (staged / unstaged / untracked).",
    run: runStatus,
  },
  {
    tool: "aiflux_validate_structure",
    command: "validate",
    label: "Validate structure",
    description:
      "Validate repository structure against its OpenSpec specs. Deterministic, zero model calls. " +
      "Returns aligned requirements, violations, docs/test gaps and a risk score.",
    run: runValidate,
  },
  {
    tool: "aiflux_arch_check",
    command: "arch",
    label: "Architecture check",
    description:
      "Run the deterministic architecture check (tier rules, import direction, file limits). " +
      "Returns status, findings and a risk score.",
    run: runArch,
  },
  {
    tool: "aiflux_draft_commit",
    command: "commit",
    label: "Draft commit message",
    description: "Draft a Conventional Commit message for the currently staged changes.",
    run: runCommit,
  },
  {
    tool: "aiflux_review",
    command: "review",
    label: "Review staged changes",
    description: "Review the currently staged changes and list concrete risks and follow-ups.",
    run: runReview,
  },
];

function toolFor(spec: CapabilitySpec, deps: AifluxExtensionDeps): ToolDefinition {
  return {
    name: spec.tool,
    label: spec.label,
    description: spec.description,
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx: ExtensionContext) {
      const text = await spec.run(deps);
      return { content: [{ type: "text", text }], details: {} };
    },
  };
}

async function surfaceReport(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  spec: CapabilitySpec,
  deps: AifluxExtensionDeps,
): Promise<void> {
  let text: string;
  try {
    text = await spec.run(deps);
  } catch (err) {
    text = `error: ${err instanceof Error ? err.message : String(err)}`;
  }
  pi.sendMessage({ customType: REPORT_CUSTOM_TYPE, content: text, display: true });
  if (ctx.hasUI) ctx.ui.notify(`${spec.label} ✓`, "info");
}

/**
 * Build the aiflux pi extension: register native providers derived from the
 * aiflux config, expose every deterministic capability as both an LLM-callable
 * tool and a direct slash command, so `aiflux chat` is a complete harness over
 * the structured workflow.
 */
export function createAifluxExtension(deps: AifluxExtensionDeps): ExtensionFactory {
  return (pi) => {
    const plan = planPiProviders(deps.loaded.config);
    for (const provider of plan.providers) pi.registerProvider(provider.name, provider.config);

    for (const spec of CAPABILITIES) {
      pi.registerTool(toolFor(spec, deps));
      pi.registerCommand(spec.command, {
        description: spec.description,
        handler: (_args, ctx) => surfaceReport(pi, ctx, spec, deps),
      });
    }
  };
}
