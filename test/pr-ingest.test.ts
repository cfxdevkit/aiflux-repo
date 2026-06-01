import { describe, expect, it } from "vitest";
import {
  type PullRequestSummary,
  classifyPr,
  formatPrDigest,
  formatPrQueue,
} from "../src/capabilities/pr-ingest.js";
import type { GatesConfig } from "../src/config.js";

const gates: GatesConfig = {
  securityPaths: ["**/*.pem", "**/keys/**"],
  protectedBranches: ["main"],
};

function pr(overrides: Partial<PullRequestSummary>): PullRequestSummary {
  return {
    number: 1,
    title: "chore: bump",
    url: "https://example.test/pr/1",
    author: "octocat",
    labels: [],
    headRefName: "topic",
    additions: 1,
    deletions: 0,
    files: [],
    isDraft: false,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("classifyPr", () => {
  it("flags dependabot PRs as deps from the bot author", () => {
    const c = classifyPr(pr({ author: "dependabot[bot]", title: "Bump lodash" }), gates);
    expect(c.source).toBe("dependabot");
    expect(c.category).toBe("deps");
  });

  it("treats security-path touches as security/high regardless of title", () => {
    const c = classifyPr(pr({ title: "fix: tidy", files: ["repos/cfx-keys/src/key.pem"] }), gates);
    expect(c.securityTouched).toBe(true);
    expect(c.category).toBe("security");
    expect(c.risk).toBe("high");
  });

  it("derives category from a conventional-commit title", () => {
    expect(classifyPr(pr({ title: "feat(ui): add button" }), gates).category).toBe("feat");
    expect(classifyPr(pr({ title: "fix: crash" }), gates).category).toBe("fix");
    expect(classifyPr(pr({ title: "docs: readme" }), gates).category).toBe("docs");
  });

  it("escalates risk with change size", () => {
    expect(classifyPr(pr({ additions: 10, deletions: 5 }), gates).risk).toBe("low");
    expect(classifyPr(pr({ additions: 120, deletions: 0 }), gates).risk).toBe("medium");
    expect(classifyPr(pr({ additions: 600, deletions: 0 }), gates).risk).toBe("high");
  });

  it("falls back to unknown for unconventional human titles", () => {
    expect(classifyPr(pr({ title: "misc tweaks" }), gates).category).toBe("unknown");
  });
});

describe("formatPrQueue", () => {
  it("reports an empty queue", () => {
    expect(formatPrQueue([])).toBe("No open pull requests.");
  });

  it("sorts high-risk PRs first", () => {
    const low = classifyPr(pr({ number: 2, title: "docs: x" }), gates);
    const high = classifyPr(pr({ number: 3, title: "fix: y", files: ["a/keys/b.txt"] }), gates);
    const out = formatPrQueue([low, high]);
    expect(out.indexOf("#3")).toBeLessThan(out.indexOf("#2"));
    expect(out).toContain("PR queue (2):");
  });
});

describe("formatPrDigest", () => {
  it("reports no PRs", () => {
    expect(formatPrDigest([])).toBe("Daily PR digest: no open pull requests.");
  });

  it("groups security and dependency PRs into sections", () => {
    const sec = classifyPr(pr({ number: 1, files: ["x/keys/y"] }), gates);
    const dep = classifyPr(pr({ number: 2, author: "dependabot[bot]", title: "Bump x" }), gates);
    const out = formatPrDigest([sec, dep]);
    expect(out).toContain("Daily PR digest — 2 open");
    expect(out).toContain("Security (1):");
    expect(out).toContain("Dependencies (1):");
  });
});
