import { spawn } from "node:child_process";
import type { AifluxConfig, GatesConfig } from "../config.js";
import { touchesSecurityPath } from "../core/policy.js";

/** A pull request as reported by `gh pr list --json ...`, normalized. */
export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  author: string;
  labels: string[];
  headRefName: string;
  additions: number;
  deletions: number;
  files: string[];
  isDraft: boolean;
  createdAt: string;
}

export type PrSource = "dependabot" | "renovate" | "bot" | "human";
export type PrCategory =
  | "security"
  | "deps"
  | "fix"
  | "feat"
  | "docs"
  | "refactor"
  | "chore"
  | "unknown";
export type PrRisk = "low" | "medium" | "high";

/** Deterministic, LLM-free classification of a PR. */
export interface PrClassification {
  number: number;
  title: string;
  url: string;
  source: PrSource;
  category: PrCategory;
  risk: PrRisk;
  securityTouched: boolean;
  isDraft: boolean;
  changedLines: number;
}

export interface ListOpenPrsOptions {
  repoDir: string;
  limit?: number;
  config: AifluxConfig;
}

const GH_FIELDS = [
  "number",
  "title",
  "url",
  "author",
  "labels",
  "headRefName",
  "additions",
  "deletions",
  "files",
  "isDraft",
  "createdAt",
].join(",");

/** List open PRs via `gh`. Deterministic; respects the tools deny policy. */
export async function listOpenPrs(opts: ListOpenPrsOptions): Promise<PullRequestSummary[]> {
  const { deny } = opts.config.tools;
  if (deny.includes("gh") || deny.includes("gh pr list")) {
    throw new Error("`gh` is denied by tools policy; cannot list pull requests");
  }
  const limit = opts.limit ?? 30;
  const raw = await run(
    "gh",
    ["pr", "list", "--state", "open", "--limit", String(limit), "--json", GH_FIELDS],
    opts.repoDir,
  );
  const parsed: unknown = JSON.parse(raw || "[]");
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalizePr);
}

function normalizePr(raw: unknown): PullRequestSummary {
  const r = (raw ?? {}) as Record<string, unknown>;
  const author = (r.author ?? {}) as Record<string, unknown>;
  const labels = Array.isArray(r.labels) ? r.labels : [];
  const files = Array.isArray(r.files) ? r.files : [];
  return {
    number: typeof r.number === "number" ? r.number : 0,
    title: typeof r.title === "string" ? r.title : "",
    url: typeof r.url === "string" ? r.url : "",
    author: typeof author.login === "string" ? author.login : "",
    labels: labels
      .map((l) => (l as Record<string, unknown>)?.name)
      .filter((n): n is string => typeof n === "string"),
    headRefName: typeof r.headRefName === "string" ? r.headRefName : "",
    additions: typeof r.additions === "number" ? r.additions : 0,
    deletions: typeof r.deletions === "number" ? r.deletions : 0,
    files: files
      .map((f) => (f as Record<string, unknown>)?.path)
      .filter((p): p is string => typeof p === "string"),
    isDraft: r.isDraft === true,
    createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
  };
}

const CONVENTIONAL = /^(feat|fix|docs|refactor|perf|test|build|ci|chore)(\([^)]*\))?!?:/i;

/** Map a conventional-commit type to a PR category. */
function categoryFromTitle(title: string): PrCategory {
  const m = CONVENTIONAL.exec(title.trim());
  if (!m) return "unknown";
  switch (m[1]?.toLowerCase()) {
    case "feat":
      return "feat";
    case "fix":
      return "fix";
    case "docs":
      return "docs";
    case "refactor":
    case "perf":
      return "refactor";
    default:
      return "chore";
  }
}

function sourceFromAuthor(login: string): PrSource {
  const l = login.toLowerCase();
  if (l.includes("dependabot")) return "dependabot";
  if (l.includes("renovate")) return "renovate";
  if (l.endsWith("[bot]") || l.endsWith("-bot")) return "bot";
  return "human";
}

/** Classify a PR deterministically. No model involved. */
export function classifyPr(pr: PullRequestSummary, gates: GatesConfig): PrClassification {
  const source = sourceFromAuthor(pr.author);
  const securityTouched = touchesSecurityPath(pr.files, gates);
  const labels = pr.labels.map((l) => l.toLowerCase());
  const changedLines = pr.additions + pr.deletions;

  let category: PrCategory;
  if (securityTouched || labels.includes("security")) {
    category = "security";
  } else if (
    source === "dependabot" ||
    source === "renovate" ||
    labels.includes("dependencies") ||
    labels.includes("deps")
  ) {
    category = "deps";
  } else {
    category = categoryFromTitle(pr.title);
  }

  let risk: PrRisk;
  if (securityTouched || category === "security" || changedLines > 500) {
    risk = "high";
  } else if (changedLines > 100) {
    risk = "medium";
  } else {
    risk = "low";
  }

  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    source,
    category,
    risk,
    securityTouched,
    isDraft: pr.isDraft,
    changedLines,
  };
}

const RISK_ORDER: Record<PrRisk, number> = { high: 0, medium: 1, low: 2 };

/** Render a deterministic, sorted PR-queue report (high risk first). */
export function formatPrQueue(items: readonly PrClassification[]): string {
  if (items.length === 0) return "No open pull requests.";
  const sorted = [...items].sort(
    (a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || a.number - b.number,
  );
  const lines = sorted.map((c) => {
    const draft = c.isDraft ? " (draft)" : "";
    return `  #${c.number} [${c.category}/${c.risk}] ${c.title}${draft} — ${c.source} — ${c.url}`;
  });
  return `PR queue (${items.length}):\n${lines.join("\n")}`;
}

/** Render a daily triage digest grouped by category, security first. */
export function formatPrDigest(items: readonly PrClassification[]): string {
  if (items.length === 0) return "Daily PR digest: no open pull requests.";
  const security = items.filter((c) => c.category === "security");
  const deps = items.filter((c) => c.category === "deps");
  const other = items.filter((c) => c.category !== "security" && c.category !== "deps");
  const section = (label: string, group: readonly PrClassification[]): string[] =>
    group.length === 0
      ? []
      : [`${label} (${group.length}):`, formatPrQueue(group).split("\n").slice(1).join("\n")];
  const blocks = [
    `Daily PR digest — ${items.length} open`,
    ...section("Security", security),
    ...section("Dependencies", deps),
    ...section("Other", other),
  ];
  return blocks.join("\n");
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
