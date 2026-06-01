import { deriveOpenAiBaseUrl } from "../agent/pi-providers.js";
import type { LoadedConfig, ProviderConfig } from "../config.js";
import { defaultProviderId } from "../config.js";
import type { MemoryRecord, MemoryStore } from "./types.js";
import { nullMemoryStore } from "./types.js";

const DEFAULT_DIMENSION = 1536;
const DEFAULT_COLLECTION = "aiflux";
const DEFAULT_AGENT_ID = "aiflux";
const DEFAULT_QDRANT_URL = "http://localhost:6333";

/** Map an aiflux openai-compat provider to a mem0 OpenAI-style endpoint. */
function openAiEndpoint(provider: ProviderConfig): { baseURL: string; apiKey: string } {
  const baseURL = deriveOpenAiBaseUrl(provider.baseUrl ?? "", provider.chatPath);
  const apiKey = provider.authEnv ? (process.env[provider.authEnv] ?? "local") : "local";
  return { baseURL, apiKey };
}

/**
 * Build the agent's episodic memory store from config.
 *
 * Local-first by default: embeddings + (optional) fact extraction run against a
 * configured openai-compat provider (e.g. Lemonade), never a cloud default. The
 * in-process `memory` vector store keeps the dev/smoke flow hermetic; switch to
 * `qdrant` for a persistent sidecar. Returns a no-op store when disabled so
 * callers never branch.
 */
export async function createMemoryStore(loaded: LoadedConfig): Promise<MemoryStore> {
  const mem = loaded.config.memory;
  if (!mem?.enabled) return nullMemoryStore;

  const providerId = mem.provider ?? defaultProviderId(loaded.config);
  const provider = loaded.config.providers[providerId];
  if (!provider || provider.kind !== "openai-compat") {
    throw new Error(
      `memory requires an openai-compat provider; '${providerId}' is ${provider?.kind ?? "missing"}`,
    );
  }

  const dimension = mem.vectorStore.dimension ?? DEFAULT_DIMENSION;
  const collectionName = mem.vectorStore.collectionName ?? DEFAULT_COLLECTION;
  const { baseURL, apiKey } = openAiEndpoint(provider);

  // Loaded lazily so the heavy mem0 dependency tree is only paid for when memory
  // is actually enabled (the common path is disabled / smoke runs).
  const { Memory } = await import("mem0ai/oss");

  const vectorStore =
    mem.vectorStore.provider === "qdrant"
      ? {
          provider: "qdrant",
          config: {
            collectionName,
            dimension,
            url: mem.vectorStore.qdrantUrl ?? DEFAULT_QDRANT_URL,
          },
        }
      : { provider: "memory", config: { collectionName, dimension } };

  const memory = new Memory({
    version: "v1.1",
    // Skip the native better-sqlite3 history store; recall comes from vectors.
    disableHistory: true,
    embedder: {
      provider: "openai",
      config: {
        apiKey,
        baseURL,
        model: mem.embedModel ?? "nomic-embed-text",
        embeddingDims: dimension,
      },
    },
    llm: {
      provider: "openai",
      config: { apiKey, baseURL, model: mem.llmModel ?? "local-model" },
    },
    vectorStore,
  });

  const agentId = mem.agentId ?? DEFAULT_AGENT_ID;
  // Default to raw storage (no LLM fact-extraction) to honour the low-token
  // ethos; set `infer: true` in config to let mem0 distil facts.
  const infer = mem.infer ?? false;

  return {
    async remember(text, opts) {
      await memory.add(text, { agentId, metadata: opts?.metadata, infer });
    },
    async recall(query, opts): Promise<MemoryRecord[]> {
      const res = await memory.search(query, { topK: opts?.limit ?? 5, filters: { agentId } });
      return res.results.map((r) => ({ id: r.id, text: r.memory, score: r.score }));
    },
    async warm() {
      // Best-effort priming so the first real recall (and any Qdrant cold start)
      // is paid at session start rather than mid-conversation.
      try {
        await memory.search("aiflux warmup", { topK: 1, filters: { agentId } });
      } catch {
        // Priming is advisory; recall paths handle their own failures.
      }
    },
  };
}

export { nullMemoryStore } from "./types.js";
