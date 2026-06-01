import { join } from "node:path";
import type { LoadedConfig } from "../config.js";
import { scanRepoFacts } from "../core/repo-facts.js";
import { loadSpecRequirements } from "../core/specs.js";
import { type StructureReport, evaluateAlignment } from "../core/structure-oracle.js";

export interface ValidateStructureInput {
  repoDir: string;
  /** Overrides config.structure.specsDir when provided. */
  specsDir?: string;
}

/**
 * The flagship deterministic capability: validate that the repository's structure
 * matches its OpenSpec specs. Runs with zero model calls.
 */
export async function validateStructure(
  input: ValidateStructureInput,
  loaded: LoadedConfig,
): Promise<StructureReport> {
  const { config } = loaded;
  const specsDir = input.specsDir ?? join(input.repoDir, config.structure.specsDir);
  const requirements = await loadSpecRequirements(specsDir);
  const facts = await scanRepoFacts(input.repoDir, config.structure);
  return evaluateAlignment(requirements, facts);
}
