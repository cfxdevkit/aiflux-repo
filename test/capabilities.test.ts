import { describe, expect, it } from "vitest";
import { draftCommit } from "../src/capabilities/commit.js";
import { reviewChanges } from "../src/capabilities/review.js";
import type { AifluxConfig } from "../src/config.js";
import { MockProvider } from "../src/providers/mock.js";
import { ProviderRegistry } from "../src/providers/registry.js";

const config: AifluxConfig = {
  version: 1,
  providers: { mock: { kind: "mock", default: true } },
  tiers: {
    t1: { provider: "mock", model: "mock-small" },
    t2: { provider: "mock", model: "mock-medium" },
    t3: { provider: "mock", model: "mock-large" },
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
    commit: { tier: "t1" },
    review: {
      tier: "t2",
      escalate: [{ when: "security_path_touched", tier: "t3" }],
    },
  },
  gates: { securityPaths: ["**/*.pem"], protectedBranches: ["main"] },
  tools: { allow: [], deny: [] },
  structure: { specsDir: "openspec/specs", packageGlobs: [], ignore: [] },
};

function registry(): ProviderRegistry {
  const r = new ProviderRegistry(config);
  r.set("mock", new MockProvider());
  return r;
}

describe("draftCommit (mock provider)", () => {
  it("produces a deterministic single-line message at tier t1", async () => {
    const result = await draftCommit(
      { numstat: "3\t1\tsrc/a.ts\n", branch: "feature/x" },
      config,
      registry(),
    );
    expect(result.tier).toBe("t1");
    expect(result.message).not.toContain("\n");
    expect(result.message.length).toBeGreaterThan(0);
  });
});

describe("reviewChanges (mock provider)", () => {
  it("escalates to t3 when a security path is touched", async () => {
    const result = await reviewChanges(
      {
        numstat: "5\t0\tconfig/key.pem\n",
        unifiedDiff: "diff --git a/config/key.pem b/config/key.pem\n",
      },
      config,
      registry(),
    );
    expect(result.securityPathTouched).toBe(true);
    expect(result.tier).toBe("t3");
    expect(result.escalatedBy).toContain("security_path_touched");
    expect(result.review.length).toBeGreaterThan(0);
  });

  it("stays on t2 for ordinary changes", async () => {
    const result = await reviewChanges(
      { numstat: "1\t0\tsrc/a.ts\n", unifiedDiff: "diff --git a/src/a.ts b/src/a.ts\n" },
      config,
      registry(),
    );
    expect(result.tier).toBe("t2");
    expect(result.securityPathTouched).toBe(false);
  });
});
