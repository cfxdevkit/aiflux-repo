/**
 * Prompt templates for the local model. These are the contract between the
 * deterministic core and the LLM: the model may only rewrite prose, never the
 * authoritative facts (tree, exports, metadata markers).
 */

export interface EnrichVars {
  name: string;
  rel: string;
  /** The deterministic skeleton markdown (with metadata markers). */
  skeleton: string;
}

const ENRICH_SYSTEM = [
  "You are a documentation enrichment assistant for a deterministic repository toolkit.",
  "You receive a STRUCTURE.md skeleton that was generated deterministically from the checked-in code.",
  "Your only job is to replace the `## Overview` section with a clear, accurate, concise human overview.",
  "",
  "Hard constraints (violating any makes your output invalid):",
  "1. Do NOT change the `## Directory Tree` block or anything inside the code fence.",
  "2. Do NOT change the `## Public Exports` list.",
  "3. Do NOT add, remove, or edit the HTML comment markers (structure-status, structure-hash).",
  "4. Do NOT invent files, exports, or behaviour not implied by the tree.",
  "5. Output the COMPLETE markdown document, nothing else (no code fences around it, no commentary).",
].join("\n");

export function buildEnrichPrompt(vars: EnrichVars): { system: string; user: string } {
  const user = [
    `Package: ${vars.name}`,
    `Path: ${vars.rel}`,
    "",
    "Enrich the `## Overview` section of the following document. Keep everything else byte-for-byte identical.",
    "",
    "---SKELETON START---",
    vars.skeleton,
    "---SKELETON END---",
  ].join("\n");
  return { system: ENRICH_SYSTEM, user };
}

export interface ValidateVars {
  name: string;
  /** The deterministic facts the prose must stay consistent with. */
  treeLines: readonly string[];
  exports: readonly string[];
  /** The (possibly enriched) document to validate. */
  document: string;
}

const VALIDATE_SYSTEM = [
  "You are a documentation validator for a deterministic repository toolkit.",
  "You are given the authoritative facts (directory tree + exports) and a STRUCTURE.md document.",
  "Decide whether the document's prose is CONSISTENT with the facts and makes no false claims.",
  "",
  "Respond with strict JSON only, matching:",
  '{ "valid": boolean, "issues": [ { "severity": "error" | "warning", "message": string } ] }',
  "Report an error for any claim contradicting the tree/exports. Report a warning for vague or misleading prose.",
].join("\n");

export function buildValidatePrompt(vars: ValidateVars): { system: string; user: string } {
  const user = [
    `Package: ${vars.name}`,
    "",
    "Authoritative directory tree:",
    "```",
    vars.treeLines.join("\n") || "(empty)",
    "```",
    "",
    "Authoritative exports:",
    vars.exports.length > 0 ? vars.exports.map((e) => `- ${e}`).join("\n") : "- (none)",
    "",
    "Document to validate:",
    "---DOC START---",
    vars.document,
    "---DOC END---",
  ].join("\n");
  return { system: VALIDATE_SYSTEM, user };
}

export interface LlmValidation {
  valid: boolean;
  issues: { severity: "error" | "warning"; message: string }[];
}

/** Tolerant parse of the validator model's JSON reply. */
export function parseValidation(text: string): LlmValidation {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    return { valid: false, issues: [{ severity: "error", message: "no JSON in model reply" }] };
  }
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Partial<LlmValidation>;
    return {
      valid: parsed.valid === true,
      issues: Array.isArray(parsed.issues) ? parsed.issues : [],
    };
  } catch {
    return {
      valid: false,
      issues: [{ severity: "error", message: "invalid JSON in model reply" }],
    };
  }
}
