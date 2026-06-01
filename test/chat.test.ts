import { describe, expect, it } from "vitest";
import { AgentSession } from "../src/capabilities/chat.js";
import type { AifluxConfig } from "../src/config.js";
import { MockProvider } from "../src/providers/mock.js";
import { ProviderRegistry } from "../src/providers/registry.js";

const config: AifluxConfig = {
  version: 1,
  providers: { mock: { kind: "mock", default: true } },
  tiers: {
    t1: { provider: "mock", model: "mock-small" },
    cloud: { provider: "mock", model: "mock-cloud" },
  },
  tokenBudget: {
    contextFraction: 0.9,
    quick: 8192,
    perAction: { chat: { maxInput: 16000, maxOutput: 2048 } },
  },
  actions: {
    chat: { tier: "t1", escalate: [{ when: "local_unavailable", tier: "cloud" }] },
  },
  gates: { securityPaths: [], protectedBranches: ["main"] },
  tools: { allow: [], deny: [] },
  structure: { specsDir: "openspec/specs", packageGlobs: [], ignore: [] },
};

function registry(): ProviderRegistry {
  const r = new ProviderRegistry(config);
  r.set("mock", new MockProvider());
  return r;
}

describe("AgentSession", () => {
  it("routes chat to tier t1 and records the exchange", async () => {
    const session = new AgentSession(config, registry());
    const reply = await session.ask("how do I check the structure?");
    expect(reply.tier).toBe("t1");
    expect(reply.text.length).toBeGreaterThan(0);
    expect(session.transcript).toHaveLength(2);
    expect(session.transcript[0]).toEqual({
      role: "user",
      content: "how do I check the structure?",
    });
    expect(session.transcript[1]?.role).toBe("assistant");
  });

  it("preserves history across turns and clears on reset", async () => {
    const session = new AgentSession(config, registry());
    await session.ask("first");
    await session.ask("second");
    expect(session.transcript).toHaveLength(4);
    session.reset();
    expect(session.transcript).toHaveLength(0);
  });

  it("escalates to the cloud tier when local is unavailable", async () => {
    const session = new AgentSession(config, registry(), { localAvailable: false });
    const reply = await session.ask("ping");
    expect(reply.tier).toBe("cloud");
    expect(reply.escalatedBy).toContain("local_unavailable");
  });
});
