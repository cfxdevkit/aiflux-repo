import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionFactory,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type Static, type TSchema, Type } from "typebox";
import { checkArch } from "../capabilities/arch.js";
import type { CommitResult } from "../capabilities/commit.js";
import { draftCommit } from "../capabilities/commit.js";
import type { GitStatus } from "../capabilities/git.js";
import { gitNumstat, gitStatus, gitUnifiedDiff, isGitRepo } from "../capabilities/git.js";
import {
  classifyPr,
  formatPrDigest,
  formatPrQueue,
  listOpenPrs,
} from "../capabilities/pr-ingest.js";
import type { PrIntakeResult } from "../capabilities/pr-intake.js";
import { intakePr } from "../capabilities/pr-intake.js";
import type { ReviewResult } from "../capabilities/review.js";
import { reviewChanges } from "../capabilities/review.js";
import { validateStructure } from "../capabilities/validate-structure.js";
import type { LoadedConfig } from "../config.js";
import type { ArchReport } from "../core/arch-check.js";
import { destructiveCommandReason } from "../core/policy.js";
import type { StructureReport } from "../core/structure-oracle.js";
import type { MemoryRecord, MemoryStore } from "../memory/types.js";
import { nullMemoryStore } from "../memory/types.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { ApplyChangeResult, NewChangeResult } from "../workflow/change.js";
import {
  applyChange,
  archiveChange,
  createChangePr,
  dropChange,
  newChange,
} from "../workflow/change.js";
import { planPiProviders } from "./pi-providers.js";

/** Everything the extension needs to reach the deterministic aiflux capabilities. */
export interface AifluxExtensionDeps {
  loaded: LoadedConfig;
  registry: ProviderRegistry;
  /** Repository root the capabilities operate on. */
  repo: string;
  localAvailable: boolean;
  /** Episodic memory store. Defaults to a no-op store when omitted. */
  memory?: MemoryStore;
  /** Register the recall/remember surfaces only when memory is enabled. */
  memoryEnabled?: boolean;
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

export function formatTriage(result: PrIntakeResult): string {
  return `${result.classification}\n\n${result.plan}`;
}

export function formatNewChange(result: NewChangeResult): string {
  const prefix = result.dryRun ? "[dry-run] " : "";
  const lines = [
    `${prefix}change '${result.name}' on branch ${result.branch}`,
    result.worktreePath ? `worktree: ${result.worktreePath}` : "(no worktree)",
  ];
  if (result.files.length) lines.push(`files: ${result.files.join(", ")}`);
  if (result.commands.length) {
    lines.push(`commands:\n${result.commands.map((c) => `  ${c}`).join("\n")}`);
  }
  return lines.join("\n");
}

export function formatChangeStatus(result: ApplyChangeResult): string {
  const lines = [
    `Change ${result.name}: ${result.state} · ${result.complete}/${result.total} tasks done`,
  ];
  for (const t of result.tasks) lines.push(`  [${t.done ? "x" : " "}] ${t.text}`);
  return lines.join("\n");
}

export function formatRecall(records: MemoryRecord[]): string {
  if (records.length === 0) return "No relevant memories.";
  return records
    .map((r, i) => `${i + 1}. ${r.text}${r.score != null ? ` (score ${r.score.toFixed(2)})` : ""}`)
    .join("\n");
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

// --- lifecycle surfaces: parameterized PR + OpenSpec change tools/commands --

/**
 * A lifecycle capability that takes typed parameters (unlike the zero-arg
 * deterministic capabilities). Exposed as both an LLM-callable tool and a
 * slash command. Safety defaults (dry-run, never merge protected) live in the
 * underlying workflow functions — these surfaces only forward intent.
 */
interface LifecycleSpec<T extends TSchema> {
  tool: string;
  command: string;
  label: string;
  description: string;
  parameters: T;
  /** Map a raw slash-command argument string into tool parameters. */
  fromArgs: (args: string) => Static<T>;
  run: (params: Static<T>, deps: AifluxExtensionDeps) => Promise<string>;
}

function registerLifecycle<T extends TSchema>(
  pi: ExtensionAPI,
  deps: AifluxExtensionDeps,
  spec: LifecycleSpec<T>,
): void {
  pi.registerTool({
    name: spec.tool,
    label: spec.label,
    description: spec.description,
    parameters: spec.parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx: ExtensionContext) {
      const text = await spec.run(params, deps);
      return { content: [{ type: "text", text }], details: {} };
    },
  });
  pi.registerCommand(spec.command, {
    description: spec.description,
    handler: async (args, ctx) => {
      let text: string;
      try {
        text = await spec.run(spec.fromArgs(args), deps);
      } catch (err) {
        text = `error: ${err instanceof Error ? err.message : String(err)}`;
      }
      pi.sendMessage({ customType: REPORT_CUSTOM_TYPE, content: text, display: true });
      if (ctx.hasUI) ctx.ui.notify(`${spec.label} ✓`, "info");
    },
  });
}

function registerLifecycleCapabilities(pi: ExtensionAPI, deps: AifluxExtensionDeps): void {
  registerLifecycle(pi, deps, {
    tool: "aiflux_pr_triage",
    command: "triage",
    label: "Triage a pull request",
    description:
      "Classify an incoming pull request and draft a numbered plan to address it. " +
      "Provide the PR title (and optionally the body). Read-only, no repository writes.",
    parameters: Type.Object({
      title: Type.String({ description: "PR title" }),
      body: Type.Optional(Type.String({ description: "PR body / description" })),
    }),
    fromArgs: (args) => ({ title: args.trim() }),
    run: async (params, d) =>
      formatTriage(
        await intakePr(
          { title: params.title, body: params.body, localAvailable: d.localAvailable },
          d.loaded.config,
          d.registry,
        ),
      ),
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_pr_queue",
    command: "pr-queue",
    label: "Triage the open PR queue",
    description:
      "List open pull requests via gh and classify each deterministically (source, category, " +
      "risk, security-touch). No model involved. Pass digest=true for a grouped daily summary.",
    parameters: Type.Object({
      limit: Type.Optional(Type.Number({ description: "max PRs (default 30)" })),
      digest: Type.Optional(Type.Boolean({ description: "grouped daily-digest view" })),
    }),
    fromArgs: (args) => ({ ...(args.trim() ? { limit: Number(args.trim()) || undefined } : {}) }),
    run: async (params, d) => {
      const prs = await listOpenPrs({
        repoDir: d.repo,
        limit: params.limit,
        config: d.loaded.config,
      });
      const classified = prs.map((p) => classifyPr(p, d.loaded.config.gates));
      return params.digest ? formatPrDigest(classified) : formatPrQueue(classified);
    },
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_change_new",
    command: "change-new",
    label: "Scaffold an OpenSpec change",
    description:
      "Scaffold a new OpenSpec change in an isolated git worktree + change/<name> branch. " +
      "Never touches the main branch. Pass dryRun=true to preview without writing.",
    parameters: Type.Object({
      name: Type.String({ description: "kebab-case change id" }),
      title: Type.Optional(Type.String({ description: "human-readable title" })),
      summary: Type.Optional(Type.String({ description: "why this change exists" })),
      dryRun: Type.Optional(Type.Boolean({ description: "plan only; write nothing" })),
    }),
    fromArgs: (args) => ({ name: args.trim() }),
    run: async (params, d) =>
      formatNewChange(
        await newChange(
          { repoDir: d.repo, name: params.name, title: params.title, summary: params.summary },
          d.loaded.config,
          { worktree: true, dryRun: params.dryRun ?? false, base: "main" },
        ),
      ),
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_change_status",
    command: "change-status",
    label: "Report change task progress",
    description:
      "Report task progress for an OpenSpec change by reading its tasks.md " +
      "(worktree-aware). Read-only. Returns completed/remaining tasks and state.",
    parameters: Type.Object({ name: Type.String({ description: "change id" }) }),
    fromArgs: (args) => ({ name: args.trim() }),
    run: async (params, d) =>
      formatChangeStatus(await applyChange({ repoDir: d.repo, name: params.name })),
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_change_pr",
    command: "change-pr",
    label: "Open a PR from a change branch",
    description:
      "Open a pull request from the change/<name> branch via gh. Dry-run by default " +
      "(prints the command). Pass execute=true to actually run gh. Never merges to protected branches.",
    parameters: Type.Object({
      name: Type.String({ description: "change id" }),
      title: Type.Optional(Type.String({ description: "PR title" })),
      summary: Type.Optional(Type.String({ description: "PR body" })),
      base: Type.Optional(Type.String({ description: "target base branch (default main)" })),
      execute: Type.Optional(Type.Boolean({ description: "actually run gh (default false)" })),
    }),
    fromArgs: (args) => ({ name: args.trim() }),
    run: async (params, d) => {
      const res = await createChangePr(
        { repoDir: d.repo, name: params.name, title: params.title, summary: params.summary },
        d.loaded.config,
        { dryRun: !(params.execute ?? false), base: params.base ?? "main" },
      );
      return `${res.dryRun ? "[dry-run] " : ""}${res.command}`;
    },
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_change_archive",
    command: "change-archive",
    label: "Archive a completed change",
    description:
      "Move a completed change into openspec/changes/archive/<name>. " +
      "Pass dryRun=true to preview.",
    parameters: Type.Object({
      name: Type.String({ description: "change id" }),
      dryRun: Type.Optional(Type.Boolean({ description: "plan only" })),
    }),
    fromArgs: (args) => ({ name: args.trim() }),
    run: async (params, d) => {
      const res = await archiveChange(
        { repoDir: d.repo, name: params.name },
        { dryRun: params.dryRun ?? false },
      );
      return `${res.dryRun ? "[dry-run] " : ""}archive ${res.from} -> ${res.to}`;
    },
  });

  registerLifecycle(pi, deps, {
    tool: "aiflux_change_drop",
    command: "change-drop",
    label: "Discard a change worktree + branch",
    description:
      "Discard a change's isolated worktree and change/<name> branch. " +
      "Never affects the main codebase. Pass force=true for a dirty worktree, dryRun=true to preview.",
    parameters: Type.Object({
      name: Type.String({ description: "change id" }),
      force: Type.Optional(Type.Boolean({ description: "force-remove a dirty worktree" })),
      dryRun: Type.Optional(Type.Boolean({ description: "plan only" })),
    }),
    fromArgs: (args) => ({ name: args.trim() }),
    run: async (params, d) => {
      const res = await dropChange(
        { repoDir: d.repo, name: params.name },
        { force: params.force ?? false, dryRun: params.dryRun ?? false },
      );
      return res.commands.map((c) => `${res.dryRun ? "[dry-run] " : ""}${c}`).join("\n");
    },
  });
}

function registerMemoryCapabilities(pi: ExtensionAPI, memory: MemoryStore): void {
  pi.registerTool({
    name: "aiflux_recall",
    label: "Recall from memory",
    description:
      "Recall the most relevant prior notes/observations for a query from the agent's episodic memory.",
    parameters: Type.Object({
      query: Type.String({ description: "what to recall" }),
      limit: Type.Optional(Type.Number({ description: "max records (default 5)" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx: ExtensionContext) {
      const records = await memory.recall(params.query, { limit: params.limit });
      return { content: [{ type: "text", text: formatRecall(records) }], details: {} };
    },
  });
  pi.registerCommand("recall", {
    description: "recall relevant notes from episodic memory",
    handler: async (args, ctx) => {
      let text: string;
      try {
        text = formatRecall(await memory.recall(args.trim()));
      } catch (err) {
        text = `error: ${err instanceof Error ? err.message : String(err)}`;
      }
      pi.sendMessage({ customType: REPORT_CUSTOM_TYPE, content: text, display: true });
      if (ctx.hasUI) ctx.ui.notify("Recall ✓", "info");
    },
  });

  pi.registerTool({
    name: "aiflux_remember",
    label: "Save to memory",
    description: "Persist a note/observation to the agent's episodic memory for later recall.",
    parameters: Type.Object({ text: Type.String({ description: "note to remember" }) }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx: ExtensionContext) {
      await memory.remember(params.text);
      return { content: [{ type: "text", text: "Remembered." }], details: {} };
    },
  });
  pi.registerCommand("remember", {
    description: "persist a note to episodic memory",
    handler: async (args, ctx) => {
      let text: string;
      try {
        await memory.remember(args.trim());
        text = "Remembered.";
      } catch (err) {
        text = `error: ${err instanceof Error ? err.message : String(err)}`;
      }
      pi.sendMessage({ customType: REPORT_CUSTOM_TYPE, content: text, display: true });
      if (ctx.hasUI) ctx.ui.notify("Remember ✓", "info");
    },
  });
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

/** Single-key slash shortcuts → full slash command. Pure and token-free so the
 * `input` hook can expand them before the agent ever sees the text. */
const SHORTCUTS: Readonly<Record<string, string>> = {
  "/s": "/status",
  "/v": "/validate",
  "/a": "/arch",
  "/c": "/commit",
  "/r": "/review",
  "/t": "/triage",
  "/q": "/pr-queue",
};

/** Expand an exact single-key shortcut to its full slash command, or return
 * `null` when the input is not a recognised shortcut. */
export function resolveShortcut(text: string): string | null {
  return SHORTCUTS[text.trim()] ?? null;
}

const SHORTCUT_HELP = [
  "aiflux shortcuts:",
  "  /s → /status     /v → /validate   /a → /arch",
  "  /c → /commit     /r → /review     /t → /triage",
  "  /q → /pr-queue   /help → this list",
].join("\n");

/**
 * Wire deterministic, philosophy-aligned event hooks. None of these consult the
 * model: the permission gate and shortcut expansion are pure local logic, the
 * progress hooks are UX-only, and the session hooks drive the mem0 lifecycle.
 */
function registerEventHooks(pi: ExtensionAPI, deps: AifluxExtensionDeps): void {
  // 1. Permission gate — block irreversible bash commands. Zero tokens.
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    const command = String(event.input.command ?? "");
    const reason = destructiveCommandReason(command);
    if (!reason) return;
    if (ctx.hasUI) {
      const ok = await ctx.ui.confirm(
        "Destructive command",
        `aiflux flagged this as ${reason}:\n\n${command}\n\nRun anyway?`,
      );
      if (ok) return;
    }
    return { block: true, reason: `aiflux blocked a destructive command: ${reason}` };
  });

  // 2. Input shortcuts + instant /help — pure local, no LLM round-trip.
  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return { action: "continue" };
    const trimmed = event.text.trim();
    if (trimmed === "/help" || trimmed === "/?") {
      if (ctx.hasUI) ctx.ui.notify(SHORTCUT_HELP, "info");
      return { action: "handled" };
    }
    const expanded = resolveShortcut(trimmed);
    if (expanded) return { action: "transform", text: expanded };
    return { action: "continue" };
  });

  // 3. Tool progress — UX only, zero token cost.
  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.hasUI) ctx.ui.setStatus("aiflux.tool", `⏳ ${event.toolName}`);
  });
  pi.on("tool_execution_end", (_event, ctx) => {
    if (ctx.hasUI) ctx.ui.setStatus("aiflux.tool", undefined);
  });

  // 4. Memory lifecycle — warm recall at start, settle at shutdown, and persist
  //    a session-scoped pointer so memory state is traceable in the transcript.
  if (deps.memoryEnabled) {
    const memory = deps.memory ?? nullMemoryStore;
    pi.on("session_start", async (event) => {
      await memory.warm?.();
      pi.appendEntry("aiflux.memory", {
        event: "session_start",
        reason: event.reason,
        at: new Date().toISOString(),
      });
    });
    pi.on("session_shutdown", async (event) => {
      await memory.flush?.();
      pi.appendEntry("aiflux.memory", {
        event: "session_shutdown",
        reason: event.reason,
        at: new Date().toISOString(),
      });
    });
  }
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

    registerLifecycleCapabilities(pi, deps);

    if (deps.memoryEnabled) registerMemoryCapabilities(pi, deps.memory ?? nullMemoryStore);

    registerEventHooks(pi, deps);
  };
}
