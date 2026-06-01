import type { GatesConfig, ToolsConfig } from "../config.js";
import { matchAny } from "./glob.js";

/** Does any changed path match a security glob? Drives review escalation. */
export function touchesSecurityPath(changedPaths: readonly string[], gates: GatesConfig): boolean {
  return changedPaths.some((p) => matchAny(gates.securityPaths, p));
}

/** Is a branch protected from automated pushes? */
export function isProtectedBranch(branch: string, gates: GatesConfig): boolean {
  return matchAny(gates.protectedBranches, branch);
}

/** Is a tool allowed and not denied? Deny always wins. */
export function isToolAllowed(tool: string, tools: ToolsConfig): boolean {
  if (tools.deny.includes(tool)) return false;
  return tools.allow.includes(tool);
}

/** Static, token-free patterns for irreversible shell commands. Each carries a
 * human reason used to explain the block. Patterns run against the raw command
 * so case-sensitive flags (e.g. `git branch -D`) stay distinct. */
const DESTRUCTIVE_PATTERNS: readonly { re: RegExp; reason: string }[] = [
  { re: /\bgit\s+push\b[^\n]*(--force(?!-with-lease)\b|\s-f\b)/i, reason: "force push" },
  { re: /\bgit\s+reset\s+--hard\b/i, reason: "hard reset (discards changes)" },
  { re: /\bgit\s+clean\s+-[a-z]*f/i, reason: "git clean force (deletes untracked files)" },
  { re: /\bgit\s+branch\s+-[a-zA-Z]*D/, reason: "force branch delete" },
  { re: /\bdd\b[^\n]*\bif=/i, reason: "raw disk write (dd)" },
  { re: /\bmkfs\b/i, reason: "filesystem format (mkfs)" },
  { re: />\s*\/dev\/(sd|nvme|hd|mmcblk)/i, reason: "overwrite block device" },
  { re: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:/, reason: "fork bomb" },
  { re: /\bchmod\s+-[a-z]*r[a-z]*\s+0*777\b/i, reason: "world-writable recursive chmod" },
  { re: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: "system power control" },
];

/**
 * Classify a shell command as destructive. Returns a human-readable reason when
 * the command is irreversible/dangerous, else `null`. Purely deterministic and
 * token-free so it can gate tool calls without an LLM round-trip.
 */
export function destructiveCommandReason(command: string): string | null {
  const cmd = command.trim();
  if (cmd.length === 0) return null;

  // `rm` is destructive only when both recursive and force flags are present.
  if (/\brm\b/i.test(cmd)) {
    const flags = cmd.match(/\s-{1,2}[a-z]+/gi)?.join(" ") ?? "";
    const recursive = /(^|\s)-{0,2}[a-z]*r/i.test(flags) || /--recursive\b/i.test(cmd);
    const force = /(^|\s)-{0,2}[a-z]*f/i.test(flags) || /--force\b/i.test(cmd);
    if (recursive && force) return "recursive force delete (rm -rf)";
  }

  for (const { re, reason } of DESTRUCTIVE_PATTERNS) {
    if (re.test(cmd)) return reason;
  }
  return null;
}
