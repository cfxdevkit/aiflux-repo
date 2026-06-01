import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface SpecScenario {
  id: string;
  title: string;
}

export interface SpecRequirement {
  /** Spec name = the folder under specsDir (e.g. "monorepo-first-pass"). */
  spec: string;
  /** Requirement heading text. */
  title: string;
  scenarios: SpecScenario[];
  /**
   * Capability/package/task tokens referenced by the requirement, extracted from
   * inline code spans (`` `name` ``). These are the alignment targets.
   */
  targets: string[];
}

/**
 * Parse OpenSpec-style `spec.md` files. The format used in the framework repo:
 *   ### Requirement: <text>
 *   #### Scenario: <text>
 *   - **WHEN** ... **THEN** ...
 *
 * Targets are the inline code spans inside the requirement block, which is how the
 * specs name the concrete packages/tasks/exports they assert.
 */
export function parseSpecMarkdown(spec: string, markdown: string): SpecRequirement[] {
  const lines = markdown.split("\n");
  const requirements: SpecRequirement[] = [];
  let current: SpecRequirement | null = null;
  let block: string[] = [];

  const flush = () => {
    if (current) {
      current.targets = extractTargets(block.join("\n"));
      requirements.push(current);
    }
    block = [];
  };

  for (const line of lines) {
    const reqMatch = /^###\s+Requirement:\s*(.+?)\s*$/.exec(line);
    if (reqMatch) {
      flush();
      current = { spec, title: reqMatch[1] ?? "", scenarios: [], targets: [] };
      continue;
    }
    const scenarioMatch = /^####\s+Scenario:\s*(.+?)\s*$/.exec(line);
    if (scenarioMatch && current) {
      const title = scenarioMatch[1] ?? "";
      current.scenarios.push({ id: slug(`${current.title}-${title}`), title });
    }
    if (current) block.push(line);
  }
  flush();
  return requirements;
}

function extractTargets(text: string): string[] {
  const targets = new Set<string>();
  const re = /`([^`]+)`/g;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: idiomatic regex loop
  while ((m = re.exec(text)) !== null) {
    const token = (m[1] ?? "").trim();
    if (token && token.length <= 80) targets.add(token);
  }
  return [...targets];
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Load every `spec.md` under `specsDir` (one folder per capability). */
export async function loadSpecRequirements(specsDir: string): Promise<SpecRequirement[]> {
  const out: SpecRequirement[] = [];
  let entries: string[];
  try {
    entries = await readdir(specsDir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const specFile = join(specsDir, entry, "spec.md");
    try {
      const st = await stat(specFile);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    const md = await readFile(specFile, "utf8");
    out.push(...parseSpecMarkdown(entry, md));
  }
  return out;
}
