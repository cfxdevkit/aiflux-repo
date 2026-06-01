import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateStructure } from "../src/capabilities/validate-structure.js";
import { loadConfig } from "../src/config.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoDir = join(here, "fixtures/sample-repo");
const specsDir = join(here, "fixtures/specs");

describe("structure oracle (validate-structure)", () => {
  it("aligns the core package and flags the missing telemetry package", async () => {
    const loaded = await loadConfig(join(here, "..", "aiflux.config.json"));
    const report = await validateStructure({ repoDir, specsDir }, loaded);

    // @sample/core requirements should align.
    expect(report.alignedRequirements.some((r) => r.includes("Core package exists"))).toBe(true);

    // telemetry package and its doc are missing => violations + docs gap.
    const orphans = report.violations.filter((v) => v.kind === "orphan-target");
    expect(orphans.some((v) => v.target === "@sample/telemetry")).toBe(true);
    expect(report.docsGaps).toContain("docs/telemetry.md");

    expect(report.stats.packages).toBeGreaterThanOrEqual(2);
    expect(report.riskScore).toBeGreaterThan(0);
    expect(report.riskScore).toBeLessThanOrEqual(1);
  });
});
