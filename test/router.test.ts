import { describe, expect, it } from "vitest";
import type { AifluxConfig } from "../src/config.js";
import { evalGate, route } from "../src/router/router.js";

const config: AifluxConfig = {
  version: 1,
  providers: {
    lemonade: { kind: "openai-compat", baseUrl: "http://local/", default: true },
    claude: { kind: "anthropic", baseUrl: "https://api.anthropic.com" },
  },
  tiers: {
    t1: { provider: "lemonade", model: "Gemma-4-26B" },
    t2: { provider: "lemonade", model: "Qwen3-Coder-Next" },
    t3: { provider: "lemonade", model: "Qwen3.5-122B" },
    cloud: { provider: "claude", model: "claude-sonnet-4.6" },
  },
  tokenBudget: {
    contextFraction: 0.9,
    quick: 8192,
    perAction: {
      commit: { maxInput: 4000, maxOutput: 256 },
      review: { maxInput: 16000, maxOutput: 1024 },
    },
  },
  actions: {
    "validate-structure": { tier: null },
    commit: { tier: "t1" },
    review: {
      tier: "t2",
      escalate: [
        { when: "security_path_touched", tier: "t3" },
        { when: "diff_lines > 800", tier: "t3" },
        { when: "oracle_risk > 0.7", tier: "t3" },
        { when: "local_unavailable", tier: "cloud" },
      ],
    },
  },
  gates: { securityPaths: [], protectedBranches: ["main"] },
  tools: { allow: [], deny: [] },
  structure: { specsDir: "openspec/specs", packageGlobs: [], ignore: [] },
};

describe("route", () => {
  it("returns no model for deterministic actions", () => {
    const d = route({ action: "validate-structure" }, config);
    expect(d.tier).toBeNull();
    expect(d.provider).toBe("none");
  });

  it("uses the base tier when no gate fires", () => {
    const d = route(
      { action: "review", diffLines: 10, oracleRisk: 0, localAvailable: true },
      config,
    );
    expect(d.tier).toBe("t2");
    expect(d.model).toBe("Qwen3-Coder-Next");
    expect(d.maxInputTokens).toBe(16000);
    expect(d.escalatedBy).toEqual([]);
  });

  it("escalates on security paths", () => {
    const d = route({ action: "review", securityPathTouched: true, localAvailable: true }, config);
    expect(d.tier).toBe("t3");
    expect(d.escalatedBy).toContain("security_path_touched");
  });

  it("escalates on large diffs", () => {
    const d = route({ action: "review", diffLines: 900, localAvailable: true }, config);
    expect(d.tier).toBe("t3");
  });

  it("falls back to cloud when local is unavailable", () => {
    const d = route({ action: "review", localAvailable: false }, config);
    expect(d.tier).toBe("cloud");
    expect(d.provider).toBe("claude");
    expect(d.escalatedBy).toContain("local_unavailable");
  });

  it("throws on unknown action", () => {
    expect(() => route({ action: "nope" }, config)).toThrow(/unknown action/);
  });
});

describe("evalGate", () => {
  it("parses numeric gates", () => {
    expect(evalGate("diff_lines > 100", { action: "x", diffLines: 101 })).toBe(true);
    expect(evalGate("diff_lines > 100", { action: "x", diffLines: 100 })).toBe(false);
    expect(evalGate("oracle_risk > 0.5", { action: "x", oracleRisk: 0.6 })).toBe(true);
  });

  it("returns false for unknown gates", () => {
    expect(evalGate("totally_unknown", { action: "x" })).toBe(false);
  });
});
