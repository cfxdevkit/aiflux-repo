import { describe, expect, it } from "vitest";
import { matchAny, matchGlob } from "../src/core/glob.js";

describe("matchGlob", () => {
  it("matches single-segment wildcards", () => {
    expect(matchGlob("packages/*/package.json", "packages/core/package.json")).toBe(true);
    expect(matchGlob("packages/*/package.json", "packages/core/src/package.json")).toBe(false);
  });

  it("matches double-star across segments", () => {
    expect(matchGlob("src/**/*.ts", "src/a/b/c.ts")).toBe(true);
    expect(matchGlob("**/secret/**", "config/secret/key.pem")).toBe(true);
  });

  it("matches `?` for a single non-slash char", () => {
    expect(matchGlob("file?.ts", "file1.ts")).toBe(true);
    expect(matchGlob("file?.ts", "file12.ts")).toBe(false);
  });

  it("escapes regex metacharacters", () => {
    expect(matchGlob("a.b+c", "a.b+c")).toBe(true);
    expect(matchGlob("a.b+c", "axbxc")).toBe(false);
  });

  it("matchAny is an OR across globs", () => {
    expect(matchAny(["a/*", "b/*"], "b/x")).toBe(true);
    expect(matchAny(["a/*", "b/*"], "c/x")).toBe(false);
  });
});
