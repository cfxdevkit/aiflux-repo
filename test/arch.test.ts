import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runArchCheck } from "../src/core/arch-check.js";
import { loadArchRules } from "../src/core/arch-rules.js";
import { scanRepoFacts } from "../src/core/repo-facts.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoDir = join(here, "fixtures/arch-repo");
const structure = {
  specsDir: "openspec/specs",
  packageGlobs: ["packages/*/package.json"],
  ignore: ["**/node_modules/**", "**/dist/**"],
};

describe("arch-rules", () => {
  it("resolves tiers by path and orders import direction", async () => {
    const rules = await loadArchRules(join(repoDir, "aiflux.arch.json"));
    expect(rules.getTierFor("packages/lib/package.json")?.id).toBe("framework");
    expect(rules.getTierFor("packages/app/package.json")?.id).toBe("projects");
    expect(rules.getTierFor("unknown/x")).toBeNull();
    // framework(0) importing projects(3) is upward => not allowed.
    expect(rules.isImportAllowed(0, 3)).toBe(false);
    // projects(3) importing framework(0) is downward => allowed.
    expect(rules.isImportAllowed(3, 0)).toBe(true);
  });

  it("filters on-release rules out of pre-release lifecycle", async () => {
    const rules = await loadArchRules(join(repoDir, "aiflux.arch.json"));
    const ids = rules.getRulesFor("framework").map((r) => r.id);
    expect(ids).toContain("no-upward-imports");
    expect(ids).not.toContain("requires-structure-doc");
  });
});

describe("arch-check", () => {
  it("flags an upward import from framework to projects", async () => {
    const rules = await loadArchRules(join(repoDir, "aiflux.arch.json"));
    const facts = await scanRepoFacts(repoDir, structure);
    const report = await runArchCheck(facts, rules);

    expect(report.status).toBe("error");
    const upward = report.findings.find((f) => f.rule === "no-upward-imports");
    expect(upward).toBeDefined();
    expect(upward?.issue).toContain("@fix/lib");
    // app -> lib is downward and must NOT be flagged (app is never the importer).
    expect(
      report.findings.some((f) => f.rule === "no-upward-imports" && f.issue.startsWith("@fix/app")),
    ).toBe(false);
    expect(report.riskScore).toBeGreaterThan(0);
  });
});
