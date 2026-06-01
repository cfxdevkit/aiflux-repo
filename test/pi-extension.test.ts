import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createAifluxExtension, resolveShortcut } from "../src/agent/pi-extension.js";
import { deriveOpenAiBaseUrl, planPiProviders } from "../src/agent/pi-providers.js";
import type { AifluxConfig, LoadedConfig } from "../src/config.js";
import { MockProvider } from "../src/providers/mock.js";
import { ProviderRegistry } from "../src/providers/registry.js";

const config: AifluxConfig = {
  version: 1,
  providers: {
    mock: { kind: "mock" },
    lemonade: {
      kind: "openai-compat",
      baseUrl: "http://host.containers.internal:13305/",
      discoveryPath: "/api/v1/models",
      chatPath: "/api/v1/chat/completions",
      minOutputTokens: 4096,
      default: true,
    },
    claude: {
      kind: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiVersion: "2023-06-01",
      authEnv: "ANTHROPIC_API_KEY",
    },
  },
  tiers: {
    t1: { provider: "lemonade", model: "Gemma-small" },
    t2: { provider: "lemonade", model: "Qwen-coder" },
    cloud: { provider: "claude", model: "claude-sonnet" },
  },
  tokenBudget: {
    contextFraction: 0.9,
    quick: 8192,
    perAction: { chat: { maxInput: 16000, maxOutput: 2048 } },
  },
  actions: { chat: { tier: "t1", escalate: [{ when: "local_unavailable", tier: "cloud" }] } },
  gates: { securityPaths: [], protectedBranches: ["main"] },
  tools: { allow: [], deny: [] },
  structure: { specsDir: "openspec/specs", packageGlobs: [], ignore: [] },
};

describe("deriveOpenAiBaseUrl", () => {
  it("strips the chat/completions suffix and joins the path", () => {
    expect(deriveOpenAiBaseUrl("http://host:13305/", "/api/v1/chat/completions")).toBe(
      "http://host:13305/api/v1",
    );
  });

  it("handles a missing chat path", () => {
    expect(deriveOpenAiBaseUrl("http://host:13305/v1", undefined)).toBe("http://host:13305/v1");
  });
});

describe("planPiProviders", () => {
  it("maps aiflux providers to native pi providers and skips mock", () => {
    const plan = planPiProviders(config);
    const names = plan.providers.map((p) => p.name).sort();
    expect(names).toEqual(["claude", "lemonade"]);

    const lemonade = plan.providers.find((p) => p.name === "lemonade");
    expect(lemonade?.config.api).toBe("openai-completions");
    expect(lemonade?.config.baseUrl).toBe("http://host.containers.internal:13305/api/v1");
    // One model per tier routed to this provider.
    expect(lemonade?.config.models?.map((m) => m.id).sort()).toEqual(["Gemma-small", "Qwen-coder"]);
    expect(lemonade?.config.authHeader).toBe(false);

    const claude = plan.providers.find((p) => p.name === "claude");
    expect(claude?.config.api).toBe("anthropic-messages");
    expect(claude?.config.apiKey).toBe("$ANTHROPIC_API_KEY");
  });

  it("advertises a large local context window by default", () => {
    const plan = planPiProviders(config);
    const lemonade = plan.providers.find((p) => p.name === "lemonade");
    for (const model of lemonade?.config.models ?? []) {
      expect(model.contextWindow).toBe(131_072);
    }
  });

  it("honors a per-provider contextWindow override", () => {
    const overridden = {
      ...config,
      providers: {
        ...config.providers,
        lemonade: { ...config.providers.lemonade, contextWindow: 262_144 },
      },
    };
    const plan = planPiProviders(overridden);
    const lemonade = plan.providers.find((p) => p.name === "lemonade");
    for (const model of lemonade?.config.models ?? []) {
      expect(model.contextWindow).toBe(262_144);
    }
  });

  it("boots from the local t1 tier", () => {
    const plan = planPiProviders(config);
    expect(plan.defaultProvider).toBe("lemonade");
    expect(plan.defaultModelId).toBe("Gemma-small");
  });
});

interface Recorder {
  providers: string[];
  tools: ToolDefinition[];
  commands: string[];
  events: string[];
}

function stubPi(): { pi: Parameters<ReturnType<typeof createAifluxExtension>>[0]; rec: Recorder } {
  const rec: Recorder = { providers: [], tools: [], commands: [], events: [] };
  // Only the methods the extension touches are needed for this test.
  const pi = {
    registerProvider: (name: string) => rec.providers.push(name),
    registerTool: (tool: ToolDefinition) => rec.tools.push(tool),
    registerCommand: (name: string) => rec.commands.push(name),
    on: (event: string) => rec.events.push(event),
    appendEntry: () => {},
  } as unknown as Parameters<ReturnType<typeof createAifluxExtension>>[0];
  return { pi, rec };
}

describe("createAifluxExtension", () => {
  async function deps() {
    const repo = await mkdtemp(join(tmpdir(), "aiflux-pi-"));
    const loaded: LoadedConfig = {
      config,
      configPath: join(repo, "aiflux.config.json"),
      rootDir: repo,
    };
    const registry = new ProviderRegistry(config);
    registry.set("mock", new MockProvider());
    return { loaded, registry, repo, localAvailable: true };
  }

  it("registers native providers plus a tool and command per capability", async () => {
    const factory = createAifluxExtension(await deps());
    const { pi, rec } = stubPi();
    await factory(pi);

    expect(rec.providers.sort()).toEqual(["claude", "lemonade"]);
    expect(rec.tools.map((t) => t.name).sort()).toEqual([
      "aiflux_arch_check",
      "aiflux_change_archive",
      "aiflux_change_drop",
      "aiflux_change_new",
      "aiflux_change_pr",
      "aiflux_change_status",
      "aiflux_draft_commit",
      "aiflux_pr_queue",
      "aiflux_pr_triage",
      "aiflux_review",
      "aiflux_status",
      "aiflux_validate_structure",
    ]);
    expect(rec.commands.sort()).toEqual([
      "arch",
      "change-archive",
      "change-drop",
      "change-new",
      "change-pr",
      "change-status",
      "commit",
      "pr-queue",
      "review",
      "status",
      "triage",
      "validate",
    ]);
  });

  it("registers deterministic event hooks (gate, shortcuts, progress)", async () => {
    const factory = createAifluxExtension(await deps());
    const { pi, rec } = stubPi();
    await factory(pi);

    expect(rec.events).toContain("tool_call");
    expect(rec.events).toContain("input");
    expect(rec.events).toContain("tool_execution_start");
    expect(rec.events).toContain("tool_execution_end");
    // Memory disabled by default → no session lifecycle hooks.
    expect(rec.events).not.toContain("session_start");
  });

  it("runs a capability tool deterministically (no model)", async () => {
    const factory = createAifluxExtension(await deps());
    const { pi, rec } = stubPi();
    await factory(pi);

    const status = rec.tools.find((t) => t.name === "aiflux_status");
    expect(status).toBeDefined();
    const noop = () => {};
    const result = await status?.execute(
      "call-1",
      {},
      new AbortController().signal,
      noop as never,
      {} as never,
    );
    const text = result?.content.find((c) => c.type === "text");
    expect(text?.type === "text" && text.text).toContain("not a git repo");
  });
});

describe("resolveShortcut", () => {
  it("expands exact single-key shortcuts", () => {
    expect(resolveShortcut("/s")).toBe("/status");
    expect(resolveShortcut("  /q  ")).toBe("/pr-queue");
    expect(resolveShortcut("/r")).toBe("/review");
  });

  it("ignores non-shortcut input", () => {
    expect(resolveShortcut("/status")).toBeNull();
    expect(resolveShortcut("hello")).toBeNull();
    expect(resolveShortcut("/s now")).toBeNull();
  });
});
