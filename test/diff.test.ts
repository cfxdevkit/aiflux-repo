import { describe, expect, it } from "vitest";
import { changedPathsFromUnified, parseNumstat } from "../src/core/diff.js";

describe("parseNumstat", () => {
  it("parses added/removed and totals", () => {
    const d = parseNumstat("3\t1\tsrc/a.ts\n10\t0\tsrc/b.ts\n");
    expect(d.files).toHaveLength(2);
    expect(d.totalAdded).toBe(13);
    expect(d.totalRemoved).toBe(1);
    expect(d.totalLines).toBe(14);
  });

  it("flags binary files", () => {
    const d = parseNumstat("-\t-\timg.png\n");
    expect(d.files[0]?.binary).toBe(true);
    expect(d.files[0]?.added).toBe(0);
  });

  it("ignores blank lines", () => {
    expect(parseNumstat("\n\n").files).toHaveLength(0);
  });
});

describe("changedPathsFromUnified", () => {
  it("extracts the b-side path", () => {
    const diff = [
      "diff --git a/src/old.ts b/src/new.ts",
      "index 1..2 100644",
      "diff --git a/keys/secret.pem b/keys/secret.pem",
    ].join("\n");
    expect(changedPathsFromUnified(diff)).toEqual(["src/new.ts", "keys/secret.pem"]);
  });
});
