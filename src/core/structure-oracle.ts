import type { RepoFacts } from "./repo-facts.js";
import type { SpecRequirement } from "./specs.js";

export type ViolationKind =
  | "unmatched-requirement"
  | "orphan-target"
  | "wording-drift"
  | "empty-spec";

export interface Violation {
  spec: string;
  kind: ViolationKind;
  requirement: string;
  target?: string;
  detail: string;
}

export interface StructureReport {
  /** Requirement ids that matched at least one repo artifact. */
  alignedRequirements: string[];
  violations: Violation[];
  /** Targets that look like docs (`*.md`, `README`, `STRUCTURE`) and are missing. */
  docsGaps: string[];
  /** Requirements whose scenarios mention tests but have no matching test file. */
  testGaps: string[];
  /** 0..1 risk score consumed by the router escalation gates. */
  riskScore: number;
  stats: { requirements: number; matched: number; packages: number; files: number };
}

/**
 * The deterministic Structure Oracle. Maps each spec requirement's targets onto
 * concrete repo artifacts (package names, scripts, files) and records violations.
 * No LLM: the model only ever narrates this report.
 */
export function evaluateAlignment(
  requirements: readonly SpecRequirement[],
  facts: RepoFacts,
): StructureReport {
  const aligned: string[] = [];
  const violations: Violation[] = [];
  const docsGaps = new Set<string>();
  const testGaps = new Set<string>();

  const packageNames = new Set(facts.packages.map((p) => p.name));
  const scriptTokens = new Set(
    facts.packages.flatMap((p) => p.scripts.map((s) => `${p.name}:${s}`)),
  );
  const bareScripts = new Set(facts.packages.flatMap((p) => p.scripts));
  const exportKeys = new Set(facts.packages.flatMap((p) => p.exportsKeys));
  const fileSet = facts.files;

  for (const req of requirements) {
    const reqId = `${req.spec} :: ${req.title}`;

    if (req.targets.length === 0) {
      violations.push({
        spec: req.spec,
        kind: "empty-spec",
        requirement: reqId,
        detail: "requirement declares no concrete targets (no inline code spans)",
      });
      continue;
    }

    let matchedAny = false;
    for (const target of req.targets) {
      const matched = matchTarget(target, {
        packageNames,
        scriptTokens,
        bareScripts,
        exportKeys,
        fileSet,
      });
      if (matched) {
        matchedAny = true;
      } else if (looksLikeArtifact(target) && !isGeneratedArtifact(target)) {
        violations.push({
          spec: req.spec,
          kind: "orphan-target",
          requirement: reqId,
          target,
          detail: `target \`${target}\` referenced by spec was not found in the repo`,
        });
        if (looksLikeDoc(target)) docsGaps.add(target);
      }
    }

    if (matchedAny) {
      aligned.push(reqId);
    } else {
      violations.push({
        spec: req.spec,
        kind: "unmatched-requirement",
        requirement: reqId,
        detail: "no target in this requirement matched any repo artifact",
      });
    }

    if (mentionsTests(req) && !hasTestArtifact(req, fileSet)) {
      testGaps.add(reqId);
    }
  }

  return {
    alignedRequirements: aligned,
    violations,
    docsGaps: [...docsGaps],
    testGaps: [...testGaps],
    riskScore: computeRisk(violations, requirements.length),
    stats: {
      requirements: requirements.length,
      matched: aligned.length,
      packages: facts.packages.length,
      files: facts.files.length,
    },
  };
}

interface MatchIndex {
  packageNames: Set<string>;
  scriptTokens: Set<string>;
  bareScripts: Set<string>;
  exportKeys: Set<string>;
  fileSet: string[];
}

function matchTarget(target: string, idx: MatchIndex): boolean {
  if (idx.packageNames.has(target)) return true;
  if (idx.scriptTokens.has(target)) return true;
  if (idx.bareScripts.has(target)) return true;
  if (idx.exportKeys.has(target)) return true;
  // `pkg:task` form
  if (target.includes(":") && idx.bareScripts.has(target.split(":").pop() ?? "")) return true;
  // file path or basename
  if (idx.fileSet.includes(target)) return true;
  if (idx.fileSet.some((f) => f.endsWith(`/${target}`) || f === target)) return true;
  return false;
}

/** Build outputs are generated, not committed — never flag them as orphans. */
function isGeneratedArtifact(target: string): boolean {
  return /^(dist|build|out|coverage|\.next|node_modules)\//.test(target);
}

function looksLikeArtifact(target: string): boolean {
  // Heuristic: skip prose-y tokens; keep things that look like ids/paths/files.
  if (target.includes(" ")) return false;
  return /[/.:-]/.test(target) || /^[a-z][a-z0-9-]+$/.test(target);
}

function looksLikeDoc(target: string): boolean {
  return /\.mdx?$/.test(target) || /readme|structure|changelog|api/i.test(target);
}

function mentionsTests(req: SpecRequirement): boolean {
  return req.scenarios.some((s) => /test|coverage|spec/i.test(s.title)) || /test/i.test(req.title);
}

function hasTestArtifact(req: SpecRequirement, files: string[]): boolean {
  const tokens = req.targets.map((t) => t.replace(/[^a-z0-9]/gi, "").toLowerCase());
  return files.some((f) => {
    if (!/\.test\.|\.spec\.|__tests__|\/test\//i.test(f)) return false;
    const norm = f.replace(/[^a-z0-9]/gi, "").toLowerCase();
    return tokens.some((t) => t.length > 2 && norm.includes(t));
  });
}

function computeRisk(violations: Violation[], total: number): number {
  if (violations.length === 0 || total === 0) return 0;
  const weights: Record<ViolationKind, number> = {
    "unmatched-requirement": 1,
    "orphan-target": 0.5,
    "wording-drift": 0.75,
    "empty-spec": 0.25,
  };
  const score = violations.reduce((s, v) => s + weights[v.kind], 0);
  return Math.min(1, score / Math.max(total, 1));
}
