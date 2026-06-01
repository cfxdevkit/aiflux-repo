import { describe, expect, it } from "vitest";
import type { GatesConfig, ToolsConfig } from "../src/config.js";
import { isProtectedBranch, isToolAllowed, touchesSecurityPath } from "../src/core/policy.js";

const gates: GatesConfig = {
  securityPaths: ["**/*.pem", "infrastructure/**", "**/keys/**"],
  protectedBranches: ["main", "release/*"],
};

describe("policy", () => {
  it("detects security paths", () => {
    expect(touchesSecurityPath(["src/a.ts", "config/key.pem"], gates)).toBe(true);
    expect(touchesSecurityPath(["src/a.ts"], gates)).toBe(false);
    expect(touchesSecurityPath(["repos/keys/index.ts"], gates)).toBe(true);
  });

  it("detects protected branches", () => {
    expect(isProtectedBranch("main", gates)).toBe(true);
    expect(isProtectedBranch("release/1.0", gates)).toBe(true);
    expect(isProtectedBranch("feature/x", gates)).toBe(false);
  });

  it("deny wins over allow for tools", () => {
    const tools: ToolsConfig = { allow: ["git", "biome"], deny: ["rm"] };
    expect(isToolAllowed("git", tools)).toBe(true);
    expect(isToolAllowed("rm", tools)).toBe(false);
    expect(isToolAllowed("curl", tools)).toBe(false);
  });
});
