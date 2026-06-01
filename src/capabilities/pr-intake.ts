import type { AifluxConfig } from "../config.js";
import { changedPathsFromUnified, parseNumstat } from "../core/diff.js";
import { touchesSecurityPath } from "../core/policy.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { route } from "../router/router.js";
import { buildContext } from "./context.js";

export interface PrIntakeInput {
  title: string;
  body?: string;
  numstat?: string;
  unifiedDiff?: string;
  localAvailable?: boolean;
}

export interface PrIntakeResult {
  classification: string;
  plan: string;
  tier: string | null;
  provider: string;
  model: string;
  escalatedBy: string[];
  inputTokens?: number;
  outputTokens?: number;
}

const SYSTEM =
  "You triage a pull request. From the title, body, and diff summary, output: " +
  "(1) a one-line classification (feat/fix/refactor/docs/chore + scope), and " +
  "(2) a short numbered implementation/verification plan. Keep it tight.";

export async function intakePr(
  input: PrIntakeInput,
  config: AifluxConfig,
  registry: ProviderRegistry,
): Promise<PrIntakeResult> {
  const diff = input.numstat ? parseNumstat(input.numstat) : undefined;
  const changedPaths = input.unifiedDiff ? changedPathsFromUnified(input.unifiedDiff) : [];

  const decision = route(
    {
      action: "pr-intake",
      diffLines: diff?.totalLines ?? 0,
      securityPathTouched: touchesSecurityPath(changedPaths, config.gates),
      localAvailable: input.localAvailable ?? true,
    },
    config,
  );

  const context = buildContext({
    diff,
    changedPaths,
    extra: { title: input.title, ...(input.body ? { body: input.body.slice(0, 500) } : {}) },
  });

  const provider = registry.get(decision.provider);
  const result = await provider.complete({
    model: decision.model,
    system: SYSTEM,
    maxOutputTokens: decision.maxOutputTokens,
    messages: [{ role: "user", content: `Triage this PR:\n\n${context}` }],
  });

  const text = result.text.trim();
  const [first, ...rest] = text.split("\n");
  return {
    classification: (first ?? "").trim(),
    plan: rest.join("\n").trim() || text,
    tier: decision.tier,
    provider: decision.provider,
    model: decision.model,
    escalatedBy: decision.escalatedBy,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  };
}
