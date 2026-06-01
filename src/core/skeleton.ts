import { createHash } from "node:crypto";

const HASH_RE = /\n<!--\s*structure-hash:\s*([a-f0-9]+)\s*-->\s*$/i;
const STATUS_RE = /<!--\s*structure-status:\s*(deterministic|enriched)\s*-->/i;

export type StructureStatus = "deterministic" | "enriched";

export interface SkeletonInput {
  /** Package or repo name, e.g. `@scope/pkg`. */
  name: string;
  /** Workspace-relative path of the package root. */
  rel: string;
  description: string;
  /** Sorted directory-tree lines (deterministic). */
  treeLines: readonly string[];
  /** Public export keys, if any. */
  exports?: string[];
}

/**
 * Render the **deterministic** structure document. This is the contract the local
 * model enriches: facts (tree, exports, path) are authoritative and must survive
 * enrichment unchanged. The embedded hash lets `detectDrift` catch staleness.
 */
export function renderStructureSkeleton(input: SkeletonInput): string {
  const tree = input.treeLines.length > 0 ? input.treeLines.join("\n") : "(empty package tree)";
  const exportLines =
    input.exports && input.exports.length > 0
      ? input.exports.map((e) => `- \`${e}\``).join("\n")
      : "- (no public exports declared)";

  const body = [
    `# \`${input.name}\` — Structure`,
    "",
    input.description || "Deterministic package structure map generated from the checked-in tree.",
    "",
    `Workspace path: \`${input.rel}\``,
    "",
    "## Directory Tree",
    "",
    "```",
    tree,
    "```",
    "",
    "## Public Exports",
    "",
    exportLines,
    "",
    "## Overview",
    "",
    "<!-- enrich: replace this section with a concise human overview. Do NOT alter the tree or exports above. -->",
    "_Pending enrichment._",
    "",
  ].join("\n");

  return embedMetadata(body, computeTreeHash(input.treeLines), { needsEnrichment: true });
}

export function computeTreeHash(entries: readonly string[]): string {
  return createHash("sha256")
    .update([...entries].sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
}

export function readEmbeddedHash(content: string): string | null {
  return content.match(HASH_RE)?.[1] ?? null;
}

export function readStatus(content: string): StructureStatus | null {
  const m = content.match(STATUS_RE);
  return (m?.[1] as StructureStatus | undefined) ?? null;
}

export function needsEnrichment(content: string): boolean {
  return readStatus(content) === "deterministic";
}

export function stripMetadata(content: string): string {
  return content
    .replace(STATUS_RE, "")
    .replace(HASH_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

export function embedMetadata(
  content: string,
  hash: string,
  opts: { needsEnrichment?: boolean } = {},
): string {
  const stripped = stripMetadata(content);
  const status: StructureStatus = opts.needsEnrichment ? "deterministic" : "enriched";
  return `${stripped}\n\n<!-- structure-status: ${status} -->\n<!-- structure-hash: ${hash} -->\n`;
}

export interface DriftResult {
  /** True when the on-disk doc no longer matches the current tree. */
  drifted: boolean;
  status: StructureStatus | null;
  embeddedHash: string | null;
  currentHash: string;
  reason: string;
}

/**
 * Deterministic validation: compare the doc's embedded hash against the current
 * tree. Drift means the structure changed but the doc (esp. enrichment) is stale.
 */
export function detectDrift(content: string, currentTreeLines: readonly string[]): DriftResult {
  const embeddedHash = readEmbeddedHash(content);
  const status = readStatus(content);
  const currentHash = computeTreeHash(currentTreeLines);
  if (embeddedHash === null) {
    return { drifted: true, status, embeddedHash, currentHash, reason: "no embedded hash found" };
  }
  if (embeddedHash !== currentHash) {
    return {
      drifted: true,
      status,
      embeddedHash,
      currentHash,
      reason: "directory tree changed since last generation",
    };
  }
  return { drifted: false, status, embeddedHash, currentHash, reason: "up to date" };
}
