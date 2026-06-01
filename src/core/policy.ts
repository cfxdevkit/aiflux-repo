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
