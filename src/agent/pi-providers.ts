import type {
  ProviderConfig as PiProviderConfig,
  ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import type { AifluxConfig } from "../config.js";

/**
 * A pi provider derived from an aiflux provider definition, plus the model ids
 * that aiflux tiers route to on it.
 */
export interface PlannedPiProvider {
  /** Provider name as registered with pi (the aiflux provider id). */
  name: string;
  config: PiProviderConfig;
}

export interface PiProviderPlan {
  providers: PlannedPiProvider[];
  /** Model id pi should boot with (the local `t1` tier when available). */
  defaultModelId?: string;
  /** Provider name that owns {@link defaultModelId}. */
  defaultProvider?: string;
}

const LOCAL_CONTEXT_WINDOW = 131_072;
const CLOUD_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_TOKENS = 4_096;

/**
 * Join an aiflux `baseUrl` with the directory portion of its `chatPath` so the
 * resulting URL is what pi's native OpenAI-completions driver will append
 * `/chat/completions` to.
 *
 * `http://host:13305/` + `/api/v1/chat/completions` -> `http://host:13305/api/v1`
 */
export function deriveOpenAiBaseUrl(baseUrl: string, chatPath: string | undefined): string {
  const dir = (chatPath ?? "").replace(/\/?chat\/completions\/?$/i, "");
  const url = new URL(baseUrl);
  const basePath = url.pathname.replace(/\/+$/, "");
  const extra = dir.replace(/^\/+/, "").replace(/\/+$/, "");
  url.pathname = extra ? `${basePath}/${extra}` : basePath;
  return url.toString().replace(/\/+$/, "");
}

function apiKeyRef(authEnv: string | undefined, fallback: string): string {
  return authEnv ? `$${authEnv}` : fallback;
}

/**
 * Map an aiflux config into native pi providers and models.
 *
 * Each aiflux provider that backs at least one tier becomes a pi provider with
 * one model per tier that routes to it. Mock providers are skipped because pi
 * speaks to real, OpenAI/Anthropic-compatible endpoints.
 */
export function planPiProviders(config: AifluxConfig): PiProviderPlan {
  const chatBudget = config.tokenBudget?.perAction?.chat;
  const maxTokensFor = (minOutputTokens: number | undefined): number =>
    Math.max(DEFAULT_MAX_TOKENS, chatBudget?.maxOutput ?? 0, minOutputTokens ?? 0);

  // Group tier models by the aiflux provider id they route to.
  const modelsByProvider = new Map<string, ProviderModelConfig[]>();
  const seen = new Map<string, Set<string>>();

  for (const tier of Object.values(config.tiers)) {
    const provider = config.providers[tier.provider];
    if (!provider || provider.kind === "mock") continue;

    const dedupe = seen.get(tier.provider) ?? new Set<string>();
    if (dedupe.has(tier.model)) continue;
    dedupe.add(tier.model);
    seen.set(tier.provider, dedupe);

    const isAnthropic = provider.kind === "anthropic";
    const model: ProviderModelConfig = {
      id: tier.model,
      name: tier.model,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow:
        provider.contextWindow ?? (isAnthropic ? CLOUD_CONTEXT_WINDOW : LOCAL_CONTEXT_WINDOW),
      maxTokens: maxTokensFor(provider.minOutputTokens),
    };

    const list = modelsByProvider.get(tier.provider) ?? [];
    list.push(model);
    modelsByProvider.set(tier.provider, list);
  }

  const providers: PlannedPiProvider[] = [];
  for (const [providerId, models] of modelsByProvider) {
    const provider = config.providers[providerId];
    if (!provider) continue;

    if (provider.kind === "anthropic") {
      providers.push({
        name: providerId,
        config: {
          name: providerId,
          baseUrl: provider.baseUrl,
          api: "anthropic-messages",
          apiKey: apiKeyRef(provider.authEnv, "$ANTHROPIC_API_KEY"),
          models,
        },
      });
      continue;
    }

    // openai-compat
    providers.push({
      name: providerId,
      config: {
        name: providerId,
        baseUrl: deriveOpenAiBaseUrl(provider.baseUrl ?? "", provider.chatPath),
        api: "openai-completions",
        apiKey: apiKeyRef(provider.authEnv, "local-no-auth"),
        authHeader: Boolean(provider.authEnv),
        models,
      },
    });
  }

  // Boot with the local `t1` tier when present, else the first planned model.
  const t1 = config.tiers.t1;
  let defaultProvider: string | undefined;
  let defaultModelId: string | undefined;
  if (t1 && config.providers[t1.provider]?.kind !== "mock") {
    defaultProvider = t1.provider;
    defaultModelId = t1.model;
  } else {
    const first = providers[0];
    defaultProvider = first?.name;
    defaultModelId = first?.config.models?.[0]?.id;
  }

  return { providers, defaultModelId, defaultProvider };
}
