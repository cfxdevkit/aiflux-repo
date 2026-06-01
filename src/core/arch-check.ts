import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ArchRules, RuleSeverity } from "./arch-rules.js";
import type { RepoFacts } from "./repo-facts.js";

export interface ArchFinding {
  severity: RuleSeverity;
  rule: string;
  /** Workspace-relative file or package path. */
  path: string;
  issue: string;
}

export interface ArchReport {
  status: "ok" | "error";
  lifecycle: string;
  packageCount: number;
  findings: ArchFinding[];
  /** 0..1 risk used by the router escalation gates. */
  riskScore: number;
}

interface ScannedPackage {
  name: string;
  dir: string;
  manifestPath: string;
  tierId: string;
  level: number;
  crossCutting: boolean;
  deps: Record<string, string>;
  devDeps: Record<string, string>;
}

const SOURCE_RE = /\.(ts|tsx|js|mjs|cjs)$/;

/**
 * Deterministic architecture validation — a port of `@cfxdevkit/arch-check`'s
 * `runArchCheck`. Enforces tier import direction, cross-cutting dev-only usage,
 * required entry files, and source-file hygiene. Zero LLM involvement.
 */
export async function runArchCheck(facts: RepoFacts, rules: ArchRules): Promise<ArchReport> {
  const packages = await scanPackages(facts, rules);
  const byName = new Map(packages.map((p) => [p.name, p]));
  const findings: ArchFinding[] = [];

  for (const pkg of packages) {
    const ruleIds = new Set(rules.getRulesFor(pkg.tierId).map((r) => r.id));

    if (ruleIds.has("no-upward-imports")) checkUpwardImports(pkg, byName, rules, findings);
    if (ruleIds.has("cross-cutting-dev-only")) checkCrossCuttingDevOnly(pkg, byName, findings);
    if (ruleIds.has("requires-src-index")) checkSrcIndex(pkg, facts, findings);
    if (ruleIds.has("requires-structure-doc")) checkStructureDoc(pkg, facts, rules, findings);
    if (ruleIds.has("file-size-hard-limit") || ruleIds.has("no-ts-nocheck")) {
      await checkSourceFiles(pkg, facts, rules, ruleIds, findings);
    }
  }

  const status = findings.some((f) => f.severity === "error") ? "error" : "ok";
  return {
    status,
    lifecycle: rules.lifecycle,
    packageCount: packages.length,
    findings,
    riskScore: computeRisk(findings, packages.length),
  };
}

async function scanPackages(facts: RepoFacts, rules: ArchRules): Promise<ScannedPackage[]> {
  const out: ScannedPackage[] = [];
  for (const pkg of facts.packages) {
    const tier = rules.getTierFor(pkg.manifestPath);
    if (!tier) continue;
    let manifest: {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    } = {};
    try {
      manifest = JSON.parse(await readFile(join(facts.rootDir, pkg.manifestPath), "utf8"));
    } catch {
      // already filtered, ignore
    }
    out.push({
      name: pkg.name,
      dir: dirname(pkg.manifestPath),
      manifestPath: pkg.manifestPath,
      tierId: tier.id,
      level: tier.level,
      crossCutting: tier.crossCutting === true,
      deps: { ...manifest.dependencies, ...manifest.peerDependencies },
      devDeps: { ...manifest.devDependencies },
    });
  }
  return out;
}

function checkUpwardImports(
  pkg: ScannedPackage,
  byName: Map<string, ScannedPackage>,
  rules: ArchRules,
  findings: ArchFinding[],
): void {
  for (const dep of Object.keys(pkg.deps)) {
    const target = byName.get(dep);
    if (!target || target.crossCutting) continue;
    if (!rules.isImportAllowed(pkg.level, target.level)) {
      findings.push({
        severity: "error",
        rule: "no-upward-imports",
        path: `${pkg.manifestPath}`,
        issue: `${pkg.name} (tier ${pkg.tierId}) runtime-imports ${dep} (tier ${target.tierId}) — upward import`,
      });
    }
  }
}

function checkCrossCuttingDevOnly(
  pkg: ScannedPackage,
  byName: Map<string, ScannedPackage>,
  findings: ArchFinding[],
): void {
  for (const dep of Object.keys(pkg.deps)) {
    const target = byName.get(dep);
    if (target?.crossCutting) {
      findings.push({
        severity: "error",
        rule: "cross-cutting-dev-only",
        path: `${pkg.manifestPath}`,
        issue: `${pkg.name} lists cross-cutting package ${dep} as a runtime dependency (must be devDependency)`,
      });
    }
  }
}

function checkSrcIndex(pkg: ScannedPackage, facts: RepoFacts, findings: ArchFinding[]): void {
  const expected = join(pkg.dir, "src/index.ts").replaceAll("\\", "/");
  if (!facts.files.includes(expected)) {
    findings.push({
      severity: "error",
      rule: "requires-src-index",
      path: `${pkg.dir}/src/index.ts`,
      issue: `${pkg.name} is missing its public entry src/index.ts`,
    });
  }
}

function checkStructureDoc(
  pkg: ScannedPackage,
  facts: RepoFacts,
  rules: ArchRules,
  findings: ArchFinding[],
): void {
  const expected = join(pkg.dir, rules.structureDoc.fileName).replaceAll("\\", "/");
  if (!facts.files.includes(expected)) {
    findings.push({
      severity: "warning",
      rule: "requires-structure-doc",
      path: expected,
      issue: `${pkg.name} is missing ${rules.structureDoc.fileName} (run \`aiflux structure scaffold\`)`,
    });
  }
}

async function checkSourceFiles(
  pkg: ScannedPackage,
  facts: RepoFacts,
  rules: ArchRules,
  ruleIds: Set<string>,
  findings: ArchFinding[],
): Promise<void> {
  const limit = rules.getRule("file-size-hard-limit")?.limit ?? 600;
  const prefix = `${pkg.dir}/`;
  for (const file of facts.files) {
    if (!file.startsWith(prefix) || !SOURCE_RE.test(file)) continue;
    let content: string;
    try {
      content = await readFile(join(facts.rootDir, file), "utf8");
    } catch {
      continue;
    }
    if (ruleIds.has("file-size-hard-limit")) {
      const lines = content.split("\n").length;
      if (lines > limit) {
        findings.push({
          severity: "error",
          rule: "file-size-hard-limit",
          path: file,
          issue: `${file} has ${lines} lines (hard limit ${limit})`,
        });
      }
    }
    if (ruleIds.has("no-ts-nocheck") && /@ts-nocheck/.test(content)) {
      findings.push({
        severity: "error",
        rule: "no-ts-nocheck",
        path: file,
        issue: `${file} contains @ts-nocheck`,
      });
    }
  }
}

function computeRisk(findings: ArchFinding[], packageCount: number): number {
  if (findings.length === 0) return 0;
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.length - errors;
  const score = errors * 1 + warnings * 0.3;
  return Math.min(1, score / Math.max(packageCount * 2, 1));
}
