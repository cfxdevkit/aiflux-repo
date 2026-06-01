import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitCommit, gitStageAll, gitStatus, isGitRepo } from "../src/capabilities/git.js";

async function tmpGitRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "aiflux-git-"));
  const git = (args: string[]) => spawnSync("git", args, { cwd: root });
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);
  git(["commit", "--allow-empty", "-q", "-m", "init"]);
  return root;
}

describe("git status helpers", () => {
  it("classifies staged, unstaged, and untracked files", async () => {
    const root = await tmpGitRepo();
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");
    await writeFile(join(root, "src", "b.ts"), "export const b = 2;\n", "utf8");
    spawnSync("git", ["add", "src/a.ts"], { cwd: root });

    const status = await gitStatus(root);
    expect(status.clean).toBe(false);
    expect(status.staged).toContain("src/a.ts");
    expect(status.untracked).toContain("src/b.ts");
  });

  it("reports a clean tree after staging and committing", async () => {
    const root = await tmpGitRepo();
    await writeFile(join(root, "file.txt"), "hello\n", "utf8");
    await gitStageAll(root);
    await gitCommit(root, "feat: add file");

    const status = await gitStatus(root);
    expect(status.clean).toBe(true);
    expect(status.staged).toHaveLength(0);
    expect(await isGitRepo(root)).toBe(true);
  });
});
