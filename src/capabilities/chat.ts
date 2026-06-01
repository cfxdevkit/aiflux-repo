import type { AifluxConfig } from "../config.js";
import type { ProviderRegistry } from "../providers/registry.js";
import type { ChatMessage } from "../providers/types.js";
import { route } from "../router/router.js";

/** One reply from the agent, with the routing decision for explainability. */
export interface ChatReply {
  text: string;
  tier: string | null;
  provider: string;
  model: string;
  escalatedBy: string[];
}

export interface AgentSessionOptions {
  localAvailable?: boolean;
  /** Override the default system prompt. */
  system?: string;
}

/**
 * Default system prompt that frames the agent around AIflux's structured workflow:
 * the deterministic core owns the facts, the model narrates and advises. The
 * operator can drive deterministic capabilities with `/` commands in a session.
 */
export const CHAT_SYSTEM = [
  "You are aiflux, a local-first repository maintenance agent.",
  "You operate a deterministic, structured workflow: the deterministic core computes the facts",
  "(structure vs. specs, architecture tiers, diffs, risk); you narrate and advise. You never invent",
  "repository structure — you reason about the facts you are given.",
  "",
  "The operator can run these structured commands in this session (prefix with /):",
  "  /status     working-tree summary (staged / unstaged / untracked)",
  "  /validate   structure vs. specs (violations, docs/test gaps, risk score)",
  "  /arch       architecture tier / import-rule check",
  "  /commit     draft a Conventional Commit for staged changes",
  "  /review     review staged changes",
  "  /help       list commands · /history show transcript · /reset clear · /exit quit",
  "",
  "Keep answers concise and actionable. When the operator wants to inspect or change the repository,",
  "recommend the matching structured command rather than guessing.",
].join("\n");

/**
 * A stateful chat session over the configured providers. History is preserved so
 * follow-ups have context; routing uses the `chat` action (local-first, cloud
 * fallback) like every other capability.
 */
export class AgentSession {
  private readonly history: ChatMessage[] = [];

  constructor(
    private readonly config: AifluxConfig,
    private readonly registry: ProviderRegistry,
    private readonly options: AgentSessionOptions = {},
  ) {}

  /** Read-only view of the conversation so far. */
  get transcript(): readonly ChatMessage[] {
    return this.history;
  }

  /** Clear the conversation history. */
  reset(): void {
    this.history.length = 0;
  }

  /** Send a message, append the exchange to history, and return the reply. */
  async ask(message: string): Promise<ChatReply> {
    const decision = route(
      { action: "chat", localAvailable: this.options.localAvailable ?? true },
      this.config,
    );
    const provider = this.registry.get(decision.provider);
    const result = await provider.complete({
      model: decision.model,
      system: this.options.system ?? CHAT_SYSTEM,
      maxOutputTokens: decision.maxOutputTokens,
      messages: [...this.history, { role: "user", content: message }],
    });
    const text = result.text.trim();
    this.history.push({ role: "user", content: message });
    this.history.push({ role: "assistant", content: text });
    return {
      text,
      tier: decision.tier,
      provider: decision.provider,
      model: decision.model,
      escalatedBy: decision.escalatedBy,
    };
  }
}
