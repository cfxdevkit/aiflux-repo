import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LoadedConfig } from "../config.js";
import { loadArchRules } from "../core/arch-rules.js";
import { scanRepoFacts } from "../core/repo-facts.js";
import {
  computeTreeHash,
  detectDrift,
  embedMetadata,
  needsEnrichment,
  renderStructureSkeleton,
} from "../core/skeleton.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { route } from "../router/router.js";
import {
  type LlmValidation,
  buildEnrichPrompt,
  buildValidatePrompt,
  parseValidation,
} from "../templates/structure.js";

export interface StructureDocInput {
  repoDir: string;
  /** Package root relative to repoDir (e.g. `packages/core`). */
  packageDir: string;
  archConfig?: string;
  localAvailable?: boolean;
}

export interface ScaffoldResult {
  name: string;
  docPath: string;
  content: string;
  treeHash: string;
}

async function resolvePackage(input: StructureDocInput, loaded: LoadedConfig) {
  const facts = await scanRepoFacts(input.repoDir, loaded.config.structure);
  const target = input.packageDir.replaceAll("\\", "/").replace(/\/$/, "");
  const pkg = facts.packages.find((p) => dirname(p.manifestPath) === target);
  if (!pkg) {
    throw new Error(`no package found at ${target} (scanned ${facts.packages.length} packages)`);
  }
  const prefix = `${target}/`;
  const treeLines = facts.files
    .filter((f) => f.startsWith(prefix))
    .map((f) => f.slice(prefix.length))
    .filter((f) => f.length > 0 && !f.startsWith("node_modules/"))
    .sort();
  const rules = await loadArchRules(input.archConfig ?? join(input.repoDir, "aiflux.arch.json"));
  const docPath = join(input.repoDir, target, rules.structureDoc.fileName);
  return { pkg, treeLines, docPath, target };
}

/** Deterministic: produce (or refresh) the structure skeleton for a package. */
export async function scaffoldStructureDoc(
  input: StructureDocInput,
  loaded: LoadedConfig,
): Promise<ScaffoldResult> {
  const { pkg, treeLines, docPath, target } = await resolvePackage(input, loaded);
  const content = renderStructureSkeleton({
    name: pkg.name,
    rel: target,
    description: "",
    treeLines,
    exports: pkg.exportsKeys,
  });
  return { name: pkg.name, docPath, content, treeHash: computeTreeHash(treeLines) };
}

export interface EnrichResult extends ScaffoldResult {
  enriched: boolean;
  /** Why enrichment was rejected, if it was. */
  rejection?: string;
  provider: string;
  model: string;
  tier: string | null;
}

/**
 * Generate a skeleton, ask the local model to enrich the prose, then verify the
 * authoritative facts survived. On any tampering we keep the deterministic doc.
 */
export async function enrichStructureDoc(
  input: StructureDocInput,
  loaded: LoadedConfig,
  registry: ProviderRegistry,
): Promise<EnrichResult> {
  const { pkg, treeLines, docPath, target } = await resolvePackage(input, loaded);
  const treeHash = computeTreeHash(treeLines);
  const skeleton = renderStructureSkeleton({
    name: pkg.name,
    rel: target,
    description: "",
    treeLines,
    exports: pkg.exportsKeys,
  });

  const decision = route(
    { action: "enrich-structure", localAvailable: input.localAvailable ?? true },
    loaded.config,
  );
  const provider = registry.get(decision.provider);
  const prompt = buildEnrichPrompt({ name: pkg.name, rel: target, skeleton });
  const result = await provider.complete({
    model: decision.model,
    system: prompt.system,
    maxOutputTokens: decision.maxOutputTokens,
    messages: [{ role: "user", content: prompt.user }],
  });

  const factsOk = preservesFacts(result.text, treeLines, pkg.exportsKeys);
  if (!factsOk.ok) {
    return {
      name: pkg.name,
      docPath,
      content: skeleton,
      treeHash,
      enriched: false,
      rejection: factsOk.reason,
      provider: decision.provider,
      model: decision.model,
      tier: decision.tier,
    };
  }

  const content = embedMetadata(result.text, treeHash, { needsEnrichment: false });
  return {
    name: pkg.name,
    docPath,
    content,
    treeHash,
    enriched: true,
    provider: decision.provider,
    model: decision.model,
    tier: decision.tier,
  };
}

export interface ValidateDocResult {
  name: string;
  docPath: string;
  exists: boolean;
  drifted: boolean;
  status: string | null;
  reason: string;
  needsEnrichment: boolean;
  /** Present only when an LLM validation pass was requested and the doc exists. */
  llm?: LlmValidation;
}

/**
 * Deterministic drift detection (hash mismatch) plus optional LLM consistency
 * validation of the enriched prose against the authoritative facts.
 */
export async function validateStructureDoc(
  input: StructureDocInput,
  loaded: LoadedConfig,
  registry?: ProviderRegistry,
): Promise<ValidateDocResult> {
  const { pkg, treeLines, docPath } = await resolvePackage(input, loaded);
  if (!existsSync(docPath)) {
    return {
      name: pkg.name,
      docPath,
      exists: false,
      drifted: true,
      status: null,
      reason: "structure doc does not exist",
      needsEnrichment: true,
    };
  }
  const content = await readFile(docPath, "utf8");
  const drift = detectDrift(content, treeLines);
  const out: ValidateDocResult = {
    name: pkg.name,
    docPath,
    exists: true,
    drifted: drift.drifted,
    status: drift.status,
    reason: drift.reason,
    needsEnrichment: needsEnrichment(content),
  };

  if (registry && drift.status === "enriched") {
    const decision = route(
      { action: "enrich-structure", localAvailable: input.localAvailable ?? true },
      loaded.config,
    );
    const provider = registry.get(decision.provider);
    const prompt = buildValidatePrompt({
      name: pkg.name,
      treeLines,
      exports: pkg.exportsKeys,
      document: content,
    });
    const result = await provider.complete({
      model: decision.model,
      system: prompt.system,
      maxOutputTokens: decision.maxOutputTokens,
      json: true,
      messages: [{ role: "user", content: prompt.user }],
    });
    out.llm = parseValidation(result.text);
  }

  return out;
}

/** Deterministic guard: the model output must contain every tree line and export verbatim. */
function preservesFacts(
  text: string,
  treeLines: readonly string[],
  exports: readonly string[],
): { ok: true } | { ok: false; reason: string } {
  for (const line of treeLines) {
    if (line && !text.includes(line)) {
      return { ok: false, reason: `tree entry missing from enriched output: ${line}` };
    }
  }
  for (const exp of exports) {
    if (exp && !text.includes(exp)) {
      return { ok: false, reason: `export missing from enriched output: ${exp}` };
    }
  }
  return { ok: true };
}
