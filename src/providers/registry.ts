import type { AifluxConfig } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { MockProvider } from "./mock.js";
import { OpenAICompatProvider } from "./openai-compat.js";
import type { Provider } from "./types.js";

/** Build a provider instance from its config entry. */
export function createProvider(id: string, config: AifluxConfig): Provider {
  const cfg = config.providers[id];
  if (!cfg) throw new Error(`unknown provider: ${id}`);
  switch (cfg.kind) {
    case "mock":
      return new MockProvider();
    case "openai-compat":
      return new OpenAICompatProvider(id, cfg);
    case "anthropic":
      return new AnthropicProvider(id, cfg);
    default:
      throw new Error(`unsupported provider kind: ${(cfg as { kind: string }).kind}`);
  }
}

/** Lazily-instantiated provider registry. */
export class ProviderRegistry {
  private readonly cache = new Map<string, Provider>();
  constructor(private readonly config: AifluxConfig) {}

  get(id: string): Provider {
    let p = this.cache.get(id);
    if (!p) {
      p = createProvider(id, this.config);
      this.cache.set(id, p);
    }
    return p;
  }

  /** Override a provider (used to force `mock` in tests/offline CLI). */
  set(id: string, provider: Provider): void {
    this.cache.set(id, provider);
  }
}
