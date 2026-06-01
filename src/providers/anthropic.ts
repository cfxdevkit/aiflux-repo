import type { ProviderConfig } from "../config.js";
import {
  type CompletionRequest,
  type CompletionResult,
  type ModelInfo,
  type Provider,
  ProviderError,
} from "./types.js";

/** Anthropic Messages API provider — the cloud escape hatch. */
export class AnthropicProvider implements Provider {
  constructor(
    readonly id: string,
    private readonly cfg: ProviderConfig,
  ) {
    if (!cfg.baseUrl) throw new ProviderError(`provider ${id} missing baseUrl`, id);
  }

  private headers(): Record<string, string> {
    const key = this.cfg.authEnv ? process.env[this.cfg.authEnv] : undefined;
    if (!key) throw new ProviderError(`missing api key (${this.cfg.authEnv})`, this.id);
    return {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": this.cfg.apiVersion ?? "2023-06-01",
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const res = await fetch(new URL("/v1/models", this.cfg.baseUrl).toString(), {
        headers: this.headers(),
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { data?: Array<{ id: string }> };
      return (body.data ?? []).map((m) => ({ id: m.id }));
    } catch {
      return [];
    }
  }

  async health(): Promise<boolean> {
    return Boolean(this.cfg.authEnv && process.env[this.cfg.authEnv]);
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const res = await fetch(new URL("/v1/messages", this.cfg.baseUrl).toString(), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxOutputTokens,
        system: req.system,
        messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      }),
    });
    if (!res.ok) {
      throw new ProviderError(`completion failed: ${await res.text()}`, this.id, res.status);
    }
    const body = (await res.json()) as {
      content?: Array<{ text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    return {
      text: body.content?.map((c) => c.text ?? "").join("") ?? "",
      model: req.model,
      provider: this.id,
      inputTokens: body.usage?.input_tokens,
      outputTokens: body.usage?.output_tokens,
    };
  }
}
