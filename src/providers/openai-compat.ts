import type { ProviderConfig } from "../config.js";
import {
  type CompletionRequest,
  type CompletionResult,
  type ModelInfo,
  type Provider,
  ProviderError,
} from "./types.js";

/**
 * OpenAI-compatible provider. Covers local Lemonade and any hosted OpenAI-style
 * endpoint (e.g. GitHub Copilot models API). Discovery and chat paths are
 * configurable so no endpoint is hardcoded.
 */
export class OpenAICompatProvider implements Provider {
  constructor(
    readonly id: string,
    private readonly cfg: ProviderConfig,
  ) {
    if (!cfg.baseUrl) throw new ProviderError(`provider ${id} missing baseUrl`, id);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const token = this.cfg.authEnv ? process.env[this.cfg.authEnv] : undefined;
    if (token) headers.authorization = `Bearer ${token}`;
    return headers;
  }

  private url(path: string): string {
    return new URL(path, this.cfg.baseUrl).toString();
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await fetch(this.url(this.cfg.discoveryPath ?? "/v1/models"), {
      headers: this.headers(),
    });
    if (!res.ok) throw new ProviderError("model discovery failed", this.id, res.status);
    const body = (await res.json()) as { data?: Array<{ id: string }> };
    return (body.data ?? []).map((m) => ({ id: m.id }));
  }

  async health(): Promise<boolean> {
    try {
      // A local server that is still loading a model can be slow to answer; only
      // abort if an explicit, positive timeout is configured. `0`/undefined waits.
      const timeoutMs = this.cfg.healthTimeoutMs ?? 0;
      const res = await fetch(this.url(this.cfg.discoveryPath ?? "/v1/models"), {
        headers: this.headers(),
        ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    // Local reasoning models consume output tokens while "thinking"; a tiny budget
    // leaves no room for the actual answer. Honor a provider-level floor so the
    // model can always finish.
    const maxTokens = Math.max(req.maxOutputTokens, this.cfg.minOutputTokens ?? 0);
    const res = await fetch(this.url(this.cfg.chatPath ?? "/v1/chat/completions"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        model: req.model,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: req.system },
          ...req.messages.map((m) => ({ role: m.role, content: m.content })),
        ],
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    if (!res.ok) {
      throw new ProviderError(`completion failed: ${await res.text()}`, this.id, res.status);
    }
    const body = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null; reasoning_content?: string; reasoning?: string };
        text?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = body.choices?.[0];
    // Some local servers (and "thinking" models) leave `content` empty and put the
    // answer in `reasoning_content`/`reasoning`, or use the legacy `text` field.
    const text =
      choice?.message?.content?.trim() ||
      choice?.message?.reasoning_content?.trim() ||
      choice?.message?.reasoning?.trim() ||
      choice?.text?.trim() ||
      "";
    return {
      text,
      model: req.model,
      provider: this.id,
      inputTokens: body.usage?.prompt_tokens,
      outputTokens: body.usage?.completion_tokens,
    };
  }
}
