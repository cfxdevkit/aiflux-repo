/**
 * Deterministic unified-diff + numstat parsing. No git invocation here — callers
 * pass raw diff text so this is pure and testable.
 */

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  /** True when the file is binary (numstat reports `-`). */
  binary: boolean;
}

export interface DiffSummary {
  files: FileChange[];
  totalAdded: number;
  totalRemoved: number;
  get totalLines(): number;
}

/** Parse `git diff --numstat` output: `<added>\t<removed>\t<path>` per line. */
export function parseNumstat(numstat: string): DiffSummary {
  const files: FileChange[] = [];
  for (const line of numstat.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    if (parts.length < 3) continue;
    const [a, r, ...rest] = parts;
    const path = rest.join("\t");
    const binary = a === "-" || r === "-";
    files.push({
      path,
      added: binary ? 0 : Number(a),
      removed: binary ? 0 : Number(r),
      binary,
    });
  }
  return summarize(files);
}

/** Extract the changed file paths from a unified diff (`diff --git a/x b/x`). */
export function changedPathsFromUnified(diff: string): string[] {
  const paths: string[] = [];
  const re = /^diff --git a\/(.+?) b\/(.+)$/gm;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: idiomatic regex loop
  while ((m = re.exec(diff)) !== null) {
    const p = m[2] ?? m[1];
    if (p) paths.push(p);
  }
  return paths;
}

function summarize(files: FileChange[]): DiffSummary {
  const totalAdded = files.reduce((s, f) => s + f.added, 0);
  const totalRemoved = files.reduce((s, f) => s + f.removed, 0);
  return {
    files,
    totalAdded,
    totalRemoved,
    get totalLines() {
      return totalAdded + totalRemoved;
    },
  };
}
