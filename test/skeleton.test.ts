import { describe, expect, it } from "vitest";
import {
  computeTreeHash,
  detectDrift,
  embedMetadata,
  needsEnrichment,
  readStatus,
  renderStructureSkeleton,
} from "../src/core/skeleton.js";

const tree = ["package.json", "src/index.ts", "src/util.ts"];

describe("skeleton enrich/validate primitives", () => {
  it("renders a deterministic skeleton needing enrichment", () => {
    const doc = renderStructureSkeleton({
      name: "@x/pkg",
      rel: "packages/pkg",
      description: "",
      treeLines: tree,
      exports: ["."],
    });
    expect(doc).toContain("# `@x/pkg` — Structure");
    expect(readStatus(doc)).toBe("deterministic");
    expect(needsEnrichment(doc)).toBe(true);
    // The embedded hash matches the tree => no drift.
    expect(detectDrift(doc, tree).drifted).toBe(false);
  });

  it("computes a stable, order-independent tree hash", () => {
    expect(computeTreeHash(tree)).toBe(computeTreeHash([...tree].reverse()));
    expect(computeTreeHash(tree)).not.toBe(computeTreeHash([...tree, "extra.ts"]));
  });

  it("detects drift when the tree changes after enrichment", () => {
    const doc = renderStructureSkeleton({
      name: "@x/pkg",
      rel: "packages/pkg",
      description: "",
      treeLines: tree,
      exports: ["."],
    });
    const enriched = embedMetadata(`${doc}\n\nHuman overview.`, computeTreeHash(tree), {
      needsEnrichment: false,
    });
    expect(readStatus(enriched)).toBe("enriched");
    expect(needsEnrichment(enriched)).toBe(false);

    const drift = detectDrift(enriched, [...tree, "src/new.ts"]);
    expect(drift.drifted).toBe(true);
    expect(drift.reason).toContain("changed");
  });
});
