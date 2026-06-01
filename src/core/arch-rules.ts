import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { matchAny } from "./glob.js";

export type Lifecycle = "pre-release" | "release";
export type RuleEnforce = "always" | "on-release";
export type RuleSeverity = "error" | "warning";

export interface TierDef {
  id: string;
  level: number;
  description: string;
  paths: string[];
}

export interface ArchRule {
  id: string;
  enforce: RuleEnforce;
  severity: RuleSeverity;
  /** `"all"` or a list of tier ids the rule applies to. */
  scope: "all" | string[];
  description: string;
  /** Optional numeric threshold (e.g. file-size limit). */
  limit?: number;
}

export interface StructureDocConfig {
  fileName: string;
  maxDepth: number;
}

export interface ArchRulesDoc {
  version: number;
  lifecycle: Lifecycle;
  crossCutting?: TierDef;
  tiers: TierDef[];
  rules: ArchRule[];
  structureDoc: StructureDocConfig;
}

export interface TierResolution {
  id: string;
  level: number;
  crossCutting?: boolean;
}

/**
 * The deterministic architecture rule model — a port of the framework monorepo's
 * `arch-rules.yaml` / `@cfxdevkit/arch-rules`. It is the single machine-readable
 * source of truth for tiers and layout rules; the LLM never decides these.
 */
export class ArchRules {
  constructor(private readonly doc: ArchRulesDoc) {}

  get lifecycle(): Lifecycle {
    return this.doc.lifecycle;
  }

  get tiers(): readonly TierDef[] {
    return this.doc.tiers;
  }

  get structureDoc(): StructureDocConfig {
    return this.doc.structureDoc;
  }

  /** Resolve a workspace-relative path to its tier (or cross-cutting / null). */
  getTierFor(path: string): TierResolution | null {
    const cc = this.doc.crossCutting;
    if (cc && matchAny(cc.paths, path)) {
      return { id: cc.id, level: cc.level, crossCutting: true };
    }
    // Most specific (highest level) match wins so generic `src/**` doesn't shadow.
    let best: TierResolution | null = null;
    for (const tier of this.doc.tiers) {
      if (matchAny(tier.paths, path) && (best === null || tier.level > best.level)) {
        best = { id: tier.id, level: tier.level };
      }
    }
    return best;
  }

  /** Rules whose scope is `all` or includes the tier, filtered by lifecycle. */
  getRulesFor(tierId: string): ArchRule[] {
    return this.doc.rules.filter((rule) => {
      const inScope = rule.scope === "all" || rule.scope.includes(tierId);
      if (!inScope) return false;
      return rule.enforce === "always" || this.lifecycle === "release";
    });
  }

  getRule(id: string): ArchRule | undefined {
    return this.doc.rules.find((r) => r.id === id);
  }

  /** Is an import from `fromTier` into `toTier` allowed (no upward imports)? */
  isImportAllowed(fromLevel: number, toLevel: number): boolean {
    // Lower level = more foundational. Importing a higher level (bigger number) is upward => disallowed.
    return toLevel <= fromLevel;
  }
}

export async function loadArchRules(path: string): Promise<ArchRules> {
  const abs = isAbsolute(path) ? path : resolve(process.cwd(), path);
  const doc = JSON.parse(await readFile(abs, "utf8")) as ArchRulesDoc;
  return new ArchRules(doc);
}
