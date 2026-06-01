import { join } from "node:path";
import type { LoadedConfig } from "../config.js";
import { type ArchReport, runArchCheck } from "../core/arch-check.js";
import { loadArchRules } from "../core/arch-rules.js";
import { scanRepoFacts } from "../core/repo-facts.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { route } from "../router/router.js";

export interface ArchCheckInput {
  repoDir: string;
  /** Overrides the default `<repoDir>/aiflux.arch.json`. */
  archConfig?: string;
  /** When true and findings exist, ask a model to summarise them. */
  narrate?: boolean;
  localAvailable?: boolean;
}

export interface ArchCheckOutput {
  report: ArchReport;
  narrative?: string;
  provider?: string;
  model?: string;
  tier?: string | null;
}

/**
 * Run the deterministic architecture check. The verdict (status/findings/risk) is
 * always computed without a model; an optional narration only explains it.
 */
export async function checkArch(
  input: ArchCheckInput,
  loaded: LoadedConfig,
  registry?: ProviderRegistry,
): Promise<ArchCheckOutput> {
  const rules = await loadArchRules(input.archConfig ?? join(input.repoDir, "aiflux.arch.json"));
  const facts = await scanRepoFacts(input.repoDir, loaded.config.structure);
  const report = await runArchCheck(facts, rules);

  if (!input.narrate || report.findings.length === 0 || !registry) {
    return { report };
  }

  const decision = route(
    {
      action: "arch-narrate",
      oracleRisk: report.riskScore,
      localAvailable: input.localAvailable ?? true,
    },
    loaded.config,
  );
  if (decision.tier === null) return { report };

  const provider = registry.get(decision.provider);
  const findingsText = report.findings
    .map((f) => `- [${f.severity}] ${f.rule} @ ${f.path}: ${f.issue}`)
    .join("\n");
  const result = await provider.complete({
    model: decision.model,
    system:
      "You explain deterministic architecture-check findings to developers. " +
      "Summarise the violations and suggest concrete fixes. Do not invent new rules.",
    maxOutputTokens: decision.maxOutputTokens,
    messages: [
      {
        role: "user",
        content: `Lifecycle: ${report.lifecycle}. ${report.findings.length} finding(s):\n${findingsText}`,
      },
    ],
  });

  return {
    report,
    narrative: result.text.trim(),
    provider: decision.provider,
    model: decision.model,
    tier: decision.tier,
  };
}
