import { describe, expect, it } from "vitest";
import { formatRecall } from "../src/agent/pi-extension.js";
import type { AifluxConfig, LoadedConfig } from "../src/config.js";
import { createMemoryStore } from "../src/memory/store.js";
import { nullMemoryStore } from "../src/memory/types.js";

function loaded(memory?: AifluxConfig["memory"]): LoadedConfig {
  const config: AifluxConfig = {
    version: 1,
    providers: {
      lemonade: {
        kind: "openai-compat",
        baseUrl: "http://host:13305/",
        chatPath: "/api/v1/chat/completions",
        default: true,
      },
      mock: { kind: "mock" },
    },
    tiers: { t1: { provider: "lemonade", model: "Gemma" } },
    tokenBudget: { contextFraction: 0.9, quick: 8192, perAction: {} },
    actions: {},
    gates: { securityPaths: [], protectedBranches: ["main"] },
    tools: { allow: [], deny: [] },
    structure: { specsDir: "openspec/specs", packageGlobs: [], ignore: [] },
    memory,
  };
  return { config, configPath: "/tmp/aiflux.config.json", rootDir: "/tmp" };
}

describe("createMemoryStore", () => {
  it("returns the no-op store when memory is disabled", async () => {
    const store = await createMemoryStore(
      loaded({ enabled: false, vectorStore: { provider: "memory" } }),
    );
    expect(store).toBe(nullMemoryStore);
    await expect(store.recall("anything")).resolves.toEqual([]);
  });

  it("returns the no-op store when memory config is absent", async () => {
    const store = await createMemoryStore(loaded(undefined));
    expect(store).toBe(nullMemoryStore);
  });

  it("rejects a non-openai-compat memory provider", async () => {
    await expect(
      createMemoryStore(
        loaded({ enabled: true, provider: "mock", vectorStore: { provider: "memory" } }),
      ),
    ).rejects.toThrow(/openai-compat/);
  });
});

describe("formatRecall", () => {
  it("reports an empty recall", () => {
    expect(formatRecall([])).toBe("No relevant memories.");
  });

  it("numbers records and shows scores when present", () => {
    const text = formatRecall([
      { id: "1", text: "prefers conventional commits", score: 0.91 },
      { id: "2", text: "main is protected" },
    ]);
    expect(text).toBe("1. prefers conventional commits (score 0.91)\n2. main is protected");
  });
});
