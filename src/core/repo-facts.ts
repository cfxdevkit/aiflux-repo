import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { StructureConfig } from "../config.js";
import { matchAny } from "./glob.js";

export interface PackageFact {
  name: string;
  /** Path to the package.json relative to the repo root. */
  manifestPath: string;
  scripts: string[];
  exportsKeys: string[];
}

export interface RepoFacts {
  rootDir: string;
  packages: PackageFact[];
  /** Source file paths relative to root (filtered by ignore globs). */
  files: string[];
}

/**
 * Deterministically scan a repository: discover packages via the configured
 * `package.json` globs, and collect a file inventory. No git, no network.
 */
export async function scanRepoFacts(
  rootDir: string,
  structure: StructureConfig,
): Promise<RepoFacts> {
  const files = await walk(rootDir, rootDir, structure.ignore);
  const packages: PackageFact[] = [];

  for (const rel of files) {
    if (!matchAny(structure.packageGlobs, rel)) continue;
    try {
      const manifest = JSON.parse(await readFile(join(rootDir, rel), "utf8")) as {
        name?: string;
        scripts?: Record<string, string>;
        exports?: Record<string, unknown> | string;
      };
      packages.push({
        name: manifest.name ?? rel,
        manifestPath: rel,
        scripts: manifest.scripts ? Object.keys(manifest.scripts) : [],
        exportsKeys:
          manifest.exports && typeof manifest.exports === "object"
            ? Object.keys(manifest.exports)
            : [],
      });
    } catch {
      // ignore unparseable manifests
    }
  }

  return { rootDir, packages, files };
}

async function walk(rootDir: string, dir: string, ignore: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = relative(rootDir, full);
    if (matchAny(ignore, rel) || matchAny(ignore, `${rel}/`)) continue;
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
      out.push(...(await walk(rootDir, full, ignore)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}
