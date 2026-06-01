import type { DiffSummary } from "../core/diff.js";
import type { StructureReport } from "../core/structure-oracle.js";

/**
 * Assemble a *compact*, deterministic context block. The whole point of AIflux is
 * that the model receives pre-digested facts, not raw repo dumps — this keeps the
 * token budget low by construction.
 */
export interface ContextInput {
  diff?: DiffSummary;
  changedPaths?: string[];
  branch?: string;
  report?: StructureReport;
  extra?: Record<string, string>;
}

export function buildContext(input: ContextInput): string {
  const lines: string[] = [];

  if (input.branch) lines.push(`branch: ${input.branch}`);

  if (input.diff) {
    lines.push(
      `diff: ${input.diff.files.length} files, +${input.diff.totalAdded}/-${input.diff.totalRemoved} (${input.diff.totalLines} lines)`,
    );
    for (const f of input.diff.files.slice(0, 25)) {
      lines.push(`  ${f.binary ? "B" : `+${f.added}/-${f.removed}`} ${f.path}`);
    }
    if (input.diff.files.length > 25) lines.push(`  …and ${input.diff.files.length - 25} more`);
  } else if (input.changedPaths?.length) {
    lines.push(`changed (${input.changedPaths.length}):`);
    for (const p of input.changedPaths.slice(0, 25)) lines.push(`  ${p}`);
  }

  if (input.report) {
    const r = input.report;
    lines.push(
      `structure: ${r.stats.matched}/${r.stats.requirements} requirements aligned, risk=${r.riskScore.toFixed(2)}`,
    );
    for (const v of r.violations.slice(0, 15)) lines.push(`  ! ${v.kind}: ${v.detail}`);
    if (r.violations.length > 15) lines.push(`  …and ${r.violations.length - 15} more violations`);
  }

  if (input.extra) {
    for (const [k, v] of Object.entries(input.extra)) lines.push(`${k}: ${v}`);
  }

  return lines.join("\n");
}
