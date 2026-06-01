export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
  /** Hint the provider to return JSON; providers may ignore it. */
  json?: boolean;
}

export interface CompletionResult {
  text: string;
  model: string;
  provider: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ModelInfo {
  id: string;
  contextWindow?: number;
  labels?: string[];
}

export interface Provider {
  readonly id: string;
  /** Discover available models. Source of truth — do not hardcode inventory. */
  listModels(): Promise<ModelInfo[]>;
  /** Cheap reachability probe used by the router's `local_unavailable` gate. */
  health(): Promise<boolean>;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
