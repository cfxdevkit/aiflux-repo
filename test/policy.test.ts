import { describe, expect, it } from "vitest";
import type { GatesConfig, ToolsConfig } from "../src/config.js";
import {
  destructiveCommandReason,
  isProtectedBranch,
  isToolAllowed,
  touchesSecurityPath,
} from "../src/core/policy.js";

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

describe("destructiveCommandReason", () => {
  it("flags irreversible commands", () => {
    expect(destructiveCommandReason("rm -rf /tmp/x")).toMatch(/rm -rf/);
    expect(destructiveCommandReason("rm -fr build")).toMatch(/rm -rf/);
    expect(destructiveCommandReason("git push --force origin main")).toMatch(/force push/);
    expect(destructiveCommandReason("git reset --hard HEAD~1")).toMatch(/hard reset/);
    expect(destructiveCommandReason("git clean -fd")).toMatch(/git clean/);
    expect(destructiveCommandReason("git branch -D feature")).toMatch(/branch delete/);
    expect(destructiveCommandReason("sudo mkfs.ext4 /dev/sda1")).toMatch(/mkfs/);
    expect(destructiveCommandReason("dd if=/dev/zero of=/dev/sda")).toMatch(/dd/);
    expect(destructiveCommandReason("echo hi > /dev/sda")).toMatch(/block device/);
    expect(destructiveCommandReason("sudo reboot")).toMatch(/power control/);
  });

  it("allows safe and reversible commands", () => {
    expect(destructiveCommandReason("rm file.txt")).toBeNull();
    expect(destructiveCommandReason("git push --force-with-lease")).toBeNull();
    expect(destructiveCommandReason("git status")).toBeNull();
    expect(destructiveCommandReason("ls -la")).toBeNull();
    expect(destructiveCommandReason("")).toBeNull();
  });
});
