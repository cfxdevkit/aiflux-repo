import { spawn } from "node:child_process";

export interface GitDiffOptions {
  cwd: string;
  /** Compare against this ref; defaults to staged changes (`--cached`). */
  ref?: string;
  staged?: boolean;
}

/** Thin git helpers. Kept separate so core/capabilities stay pure & testable. */
export async function gitNumstat(opts: GitDiffOptions): Promise<string> {
  const args = ["diff", "--numstat"];
  if (opts.staged) args.push("--cached");
  if (opts.ref) args.push(opts.ref);
  return run("git", args, opts.cwd);
}

export async function gitUnifiedDiff(opts: GitDiffOptions): Promise<string> {
  const args = ["diff"];
  if (opts.staged) args.push("--cached");
  if (opts.ref) args.push(opts.ref);
  return run("git", args, opts.cwd);
}

export async function gitCurrentBranch(cwd: string): Promise<string> {
  return (await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd)).trim();
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    await run("git", ["rev-parse", "--is-inside-work-tree"], cwd);
    return true;
  } catch {
    return false;
  }
}

function run(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} ${args.join(" ")} exited ${code}: ${err.trim()}`));
    });
  });
}
