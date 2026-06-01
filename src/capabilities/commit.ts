import type { AifluxConfig } from "../config.js";
import { changedPathsFromUnified, parseNumstat } from "../core/diff.js";
import { touchesSecurityPath } from "../core/policy.js";
import type { ProviderRegistry } from "../providers/registry.js";
import { route } from "../router/router.js";
import { buildContext } from "./context.js";

export interface CommitInput {
  /** `git diff --numstat` output. */
  numstat: string;
  /** Unified diff (used to derive changed paths for the security gate). */
  unifiedDiff?: string;
  branch?: string;
  localAvailable?: boolean;
}

export interface CommitResult {
  message: string;
  tier: string | null;
  provider: string;
  model: string;
  escalatedBy: string[];
  inputTokens?: number;
  outputTokens?: number;
}

const SYSTEM =
  "You write a single Conventional Commit message (type: subject, <=72 chars). " +
  "Output only the message. No body unless changes are large.";

export async function draftCommit(
  input: CommitInput,
  config: AifluxConfig,
  registry: ProviderRegistry,
): Promise<CommitResult> {
  const diff = parseNumstat(input.numstat);
  const changedPaths = input.unifiedDiff
    ? changedPathsFromUnified(input.unifiedDiff)
    : diff.files.map((f) => f.path);

  const decision = route(
    {
      action: "commit",
      diffLines: diff.totalLines,
      securityPathTouched: touchesSecurityPath(changedPaths, config.gates),
      localAvailable: input.localAvailable ?? true,
    },
    config,
  );

  const context = buildContext({ diff, branch: input.branch });
  const provider = registry.get(decision.provider);
  const result = await provider.complete({
    model: decision.model,
    system: SYSTEM,
    maxOutputTokens: decision.maxOutputTokens,
    messages: [{ role: "user", content: `Write a commit message for:\n\n${context}` }],
  });

  return {
    message: result.text.trim().split("\n")[0] ?? result.text.trim(),
    tier: decision.tier,
    provider: decision.provider,
    model: decision.model,
    escalatedBy: decision.escalatedBy,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  };
}
