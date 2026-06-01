import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  applyChange,
  archiveChange,
  createChangePr,
  dropChange,
  newChange,
} from "../src/workflow/change.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoDir = join(here, "..");
const configPath = join(here, "..", "aiflux.config.json");

describe("change workflow (dry-run, isolated)", () => {
  it("plans an isolated worktree + scaffolds change artifacts", async () => {
    const loaded = await loadConfig(configPath);
    const res = await newChange(
      {
        repoDir,
        name: "Add Rate Limiter",
        title: "Add rate limiter",
        summary: "Protect the API.",
        capabilities: ["rate limiting"],
      },
      loaded.config,
      { worktree: true, dryRun: true },
    );
    expect(res.name).toBe("add-rate-limiter");
    expect(res.branch).toBe("change/add-rate-limiter");
    expect(res.worktreePath).toContain(".aiflux/worktrees/add-rate-limiter");
    expect(res.files).toContain("proposal.md");
    expect(res.files).toContain("design.md");
    expect(res.files).toContain("tasks.md");
    expect(res.files.some((f) => f.includes("rate-limiting"))).toBe(true);
    expect(res.commands[0]).toContain("git worktree add -b change/add-rate-limiter");
    expect(res.dryRun).toBe(true);
  });

  it("emits a gated dry-run PR command", async () => {
    const loaded = await loadConfig(configPath);
    const res = await createChangePr(
      { repoDir, name: "add-rate-limiter", title: "Add rate limiter" },
      loaded.config,
      { dryRun: true, base: "main" },
    );
    expect(res.dryRun).toBe(true);
    expect(res.base).toBe("main");
    expect(res.command).toContain("gh pr create --base main --head change/add-rate-limiter");
  });

  it("plans a drop that removes the worktree and branch", async () => {
    const res = await dropChange({ repoDir, name: "add-rate-limiter" }, { dryRun: true });
    expect(res.branch).toBe("change/add-rate-limiter");
    expect(res.commands.some((c) => c.includes("git worktree remove"))).toBe(true);
    expect(res.commands.some((c) => c.includes("git branch -D change/add-rate-limiter"))).toBe(
      true,
    );
  });
});

describe("change apply + archive (deterministic, tmp repo)", () => {
  async function scaffoldRepo(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "aiflux-change-"));
    const changeDir = join(root, "openspec", "changes", "demo");
    await mkdir(changeDir, { recursive: true });
    await writeFile(
      join(changeDir, "tasks.md"),
      "# Tasks\n\n- [x] design the api\n- [x] write the handler\n- [ ] add tests\n",
      "utf8",
    );
    return root;
  }

  it("reports task progress", async () => {
    const root = await scaffoldRepo();
    const res = await applyChange({ repoDir: root, name: "demo" });
    expect(res.total).toBe(3);
    expect(res.complete).toBe(2);
    expect(res.remaining).toBe(1);
    expect(res.state).toBe("in_progress");
    expect(res.tasks[0]).toEqual({ done: true, text: "design the api" });
  });

  it("flags a change with no tasks as blocked", async () => {
    const root = await mkdtemp(join(tmpdir(), "aiflux-change-"));
    const res = await applyChange({ repoDir: root, name: "missing" });
    expect(res.state).toBe("blocked");
    expect(res.total).toBe(0);
  });

  it("plans an archive move without touching disk in dry-run", async () => {
    const root = await scaffoldRepo();
    const res = await archiveChange({ repoDir: root, name: "demo" }, { dryRun: true });
    expect(res.dryRun).toBe(true);
    expect(res.archived).toBe(false);
    expect(res.to).toContain(join("openspec", "changes", "archive", "demo"));
    expect(existsSync(res.from)).toBe(true);
  });

  it("moves a change into the archive folder", async () => {
    const root = await scaffoldRepo();
    const res = await archiveChange({ repoDir: root, name: "demo" });
    expect(res.archived).toBe(true);
    expect(existsSync(res.from)).toBe(false);
    expect(existsSync(res.to)).toBe(true);
  });
});
