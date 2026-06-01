import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

/** A configured inference provider. */
export interface ProviderConfig {
  kind: "mock" | "openai-compat" | "anthropic";
  baseUrl?: string;
  discoveryPath?: string;
  chatPath?: string;
  apiVersion?: string;
  /** Name of the environment variable holding the bearer token / api key. */
  authEnv?: string;
  /**
   * Minimum `max_tokens` to request from this provider. Local reasoning models
   * spend output tokens on hidden thinking before emitting an answer, so a tiny
   * per-action budget starves them into an empty response. This floor guarantees
   * room; it does not affect the compact, deterministic *input* context.
   */
  minOutputTokens?: number;
  /**
   * Context window (in tokens) advertised to the pi agent for this provider's
   * models. Local servers (e.g. Lemonade) often support far larger windows than
   * the conservative default; set this to the model's real maximum so pi can use
   * the full context instead of compacting early.
   */
  contextWindow?: number;
  /**
   * Timeout (ms) for the provider health probe. `0` (or omitted) disables the
   * timeout entirely so a local server that is still loading a model is not
   * prematurely treated as unavailable.
   */
  healthTimeoutMs?: number;
  default?: boolean;
}

export interface TierConfig {
  provider: string;
  model: string;
}

export interface EscalationRule {
  when: string;
  tier: string;
}

export interface ActionConfig {
  /** `null` => deterministic, no model. */
  tier: string | null;
  escalate?: EscalationRule[];
}

export interface TokenBudget {
  contextFraction: number;
  quick: number;
  perAction: Record<string, { maxInput: number; maxOutput: number }>;
}

export interface GatesConfig {
  securityPaths: string[];
  protectedBranches: string[];
}

export interface ToolsConfig {
  allow: string[];
  deny: string[];
}

export interface StructureConfig {
  specsDir: string;
  packageGlobs: string[];
  ignore: string[];
}

export interface MemoryVectorStoreConfig {
  /** `memory` = in-process (hermetic, non-persistent); `qdrant` = sidecar. */
  provider: "memory" | "qdrant";
  collectionName?: string;
  /** Qdrant REST endpoint, used only when provider is `qdrant`. */
  qdrantUrl?: string;
  /** Embedding dimension; must match the embed model. */
  dimension?: number;
}

export interface MemoryConfig {
  enabled: boolean;
  /** Logical scope key for stored memories (defaults to "aiflux"). */
  agentId?: string;
  /** Which configured openai-compat provider serves embeddings/extraction. */
  provider?: string;
  embedModel?: string;
  llmModel?: string;
  /** When true, mem0 distils facts via the LLM; otherwise stores raw text. */
  infer?: boolean;
  vectorStore: MemoryVectorStoreConfig;
}

export interface AifluxConfig {
  version: number;
  providers: Record<string, ProviderConfig>;
  tiers: Record<string, TierConfig>;
  tokenBudget: TokenBudget;
  actions: Record<string, ActionConfig>;
  gates: GatesConfig;
  tools: ToolsConfig;
  structure: StructureConfig;
  memory?: MemoryConfig;
}

/** Resolved config plus the directory it was loaded from (for relative paths). */
export interface LoadedConfig {
  config: AifluxConfig;
  configPath: string;
  rootDir: string;
}

const DEFAULTS: Pick<AifluxConfig, "tokenBudget" | "gates" | "tools" | "structure"> = {
  tokenBudget: { contextFraction: 0.9, quick: 8192, perAction: {} },
  gates: { securityPaths: [], protectedBranches: ["main"] },
  tools: { allow: [], deny: [] },
  structure: { specsDir: "openspec/specs", packageGlobs: ["packages/*/package.json"], ignore: [] },
};

export async function loadConfig(configPath: string): Promise<LoadedConfig> {
  const abs = isAbsolute(configPath) ? configPath : resolve(process.cwd(), configPath);
  const raw = await readFile(abs, "utf8");
  const parsed = JSON.parse(raw) as Partial<AifluxConfig>;
  const config: AifluxConfig = {
    version: parsed.version ?? 1,
    providers: parsed.providers ?? {},
    tiers: parsed.tiers ?? {},
    actions: parsed.actions ?? {},
    tokenBudget: { ...DEFAULTS.tokenBudget, ...parsed.tokenBudget },
    gates: { ...DEFAULTS.gates, ...parsed.gates },
    tools: { ...DEFAULTS.tools, ...parsed.tools },
    structure: { ...DEFAULTS.structure, ...parsed.structure },
    memory: parsed.memory ?? { enabled: false, vectorStore: { provider: "memory" } },
  };
  return { config, configPath: abs, rootDir: dirname(abs) };
}

/** Returns the id of the provider marked `default`, or the first one. */
export function defaultProviderId(config: AifluxConfig): string {
  for (const [id, p] of Object.entries(config.providers)) {
    if (p.default) return id;
  }
  const first = Object.keys(config.providers)[0];
  if (!first) throw new Error("no providers configured");
  return first;
}
