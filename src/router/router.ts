import type { AifluxConfig } from "../config.js";

export interface RouteRequest {
  action: string;
  diffLines?: number;
  securityPathTouched?: boolean;
  oracleRisk?: number;
  localAvailable?: boolean;
}

export interface RouteDecision {
  action: string;
  provider: string;
  model: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  tier: string | null;
  /** Which escalation gates fired, for explainability. */
  escalatedBy: string[];
}

const DEFAULT_BUDGET = { maxInput: 8000, maxOutput: 1024 };

/**
 * Deterministic tier/provider selection. Replaces the old baseUrl short-circuit:
 * cloud and local are symmetric peers chosen by policy. `local_unavailable`
 * auto-selects the cloud escape hatch, so a provider can never silently disappear.
 */
export function route(req: RouteRequest, config: AifluxConfig): RouteDecision {
  const action = config.actions[req.action];
  if (!action) {
    throw new Error(
      `unknown action: ${req.action} (configured: ${Object.keys(config.actions).join(", ")})`,
    );
  }

  // Deterministic action: no model.
  if (action.tier === null) {
    return {
      action: req.action,
      provider: "none",
      model: "none",
      maxInputTokens: 0,
      maxOutputTokens: 0,
      tier: null,
      escalatedBy: [],
    };
  }

  let tier = action.tier;
  const escalatedBy: string[] = [];
  for (const rule of action.escalate ?? []) {
    if (evalGate(rule.when, req)) {
      tier = rule.tier;
      escalatedBy.push(rule.when);
    }
  }

  const tierConfig = config.tiers[tier];
  if (!tierConfig) throw new Error(`action ${req.action} routed to unknown tier: ${tier}`);

  const budget = config.tokenBudget.perAction[req.action] ?? DEFAULT_BUDGET;
  return {
    action: req.action,
    provider: tierConfig.provider,
    model: tierConfig.model,
    maxInputTokens: budget.maxInput,
    maxOutputTokens: budget.maxOutput,
    tier,
    escalatedBy,
  };
}

/** Tiny, safe gate evaluator — intentionally NOT a general expression engine. */
export function evalGate(expr: string, req: RouteRequest): boolean {
  switch (expr) {
    case "security_path_touched":
      return req.securityPathTouched === true;
    case "local_unavailable":
      return req.localAvailable === false;
    default: {
      const diff = /^diff_lines\s*>\s*(\d+)$/.exec(expr);
      if (diff) return (req.diffLines ?? 0) > Number(diff[1]);
      const risk = /^oracle_risk\s*>\s*([\d.]+)$/.exec(expr);
      if (risk) return (req.oracleRisk ?? 0) > Number(risk[1]);
      return false; // unknown gate never escalates
    }
  }
}
