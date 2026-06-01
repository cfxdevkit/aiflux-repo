import type { AifluxConfig } from "../config.js";
import { changedPathsFromUnified, parseNumstat } from "../core/diff.js";
import { touchesSecurityPath } from "../core/policy.js";
import type { StructureReport } from "../core/structure-oracle.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { route } from "../router/router.js";
import { buildContext } from "./context.js";

export interface ReviewInput {
  numstat: string;
  unifiedDiff: string;
  branch?: string;
  report?: StructureReport;
  localAvailable?: boolean;
}

export interface ReviewResult {
  review: string;
  securityPathTouched: boolean;
  tier: string | null;
  provider: string;
  model: string;
  escalatedBy: string[];
  inputTokens?: number;
  outputTokens?: number;
}

const SYSTEM =
  "You are a senior reviewer. Given a pre-digested diff summary and structure report, " +
  "list concrete risks and required follow-ups as terse bullet points. Be specific. No filler.";

export async function reviewChanges(
  input: ReviewInput,
  config: AifluxConfig,
  registry: ProviderRegistry,
): Promise<ReviewResult> {
  const diff = parseNumstat(input.numstat);
  const changedPaths = changedPathsFromUnified(input.unifiedDiff);
  const securityPathTouched = touchesSecurityPath(changedPaths, config.gates);

  const decision = route(
    {
      action: "review",
      diffLines: diff.totalLines,
      securityPathTouched,
      oracleRisk: input.report?.riskScore ?? 0,
      localAvailable: input.localAvailable ?? true,
    },
    config,
  );

  const context = buildContext({
    diff,
    changedPaths,
    branch: input.branch,
    report: input.report,
    extra: securityPathTouched ? { security: "changes touch security-sensitive paths" } : undefined,
  });

  const provider = registry.get(decision.provider);
  const result = await provider.complete({
    model: decision.model,
    system: SYSTEM,
    maxOutputTokens: decision.maxOutputTokens,
    messages: [{ role: "user", content: `Review these changes:\n\n${context}` }],
  });

  return {
    review: result.text.trim(),
    securityPathTouched,
    tier: decision.tier,
    provider: decision.provider,
    model: decision.model,
    escalatedBy: decision.escalatedBy,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  };
}
