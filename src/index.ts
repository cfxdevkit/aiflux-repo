// Config
export {
  type AifluxConfig,
  type ActionConfig,
  defaultProviderId,
  type GatesConfig,
  type LoadedConfig,
  loadConfig,
  type ProviderConfig,
  type StructureConfig,
  type TierConfig,
  type TokenBudget,
  type ToolsConfig,
} from "./config.js";
// Deterministic core
export {
  changedPathsFromUnified,
  type DiffSummary,
  type FileChange,
  parseNumstat,
} from "./core/diff.js";
export { matchAny, matchGlob } from "./core/glob.js";
export { isProtectedBranch, isToolAllowed, touchesSecurityPath } from "./core/policy.js";
export { type PackageFact, type RepoFacts, scanRepoFacts } from "./core/repo-facts.js";
export {
  loadSpecRequirements,
  parseSpecMarkdown,
  type SpecRequirement,
} from "./core/specs.js";
export {
  evaluateAlignment,
  type StructureReport,
  type Violation,
} from "./core/structure-oracle.js";
// Router
export { evalGate, route, type RouteDecision, type RouteRequest } from "./router/router.js";
// Providers
export { MockProvider } from "./providers/mock.js";
export { createProvider, ProviderRegistry } from "./providers/registry.js";
export {
  type CompletionRequest,
  type CompletionResult,
  type ModelInfo,
  type Provider,
  ProviderError,
} from "./providers/types.js";
// Capabilities
export { draftCommit, type CommitResult } from "./capabilities/commit.js";
export { intakePr, type PrIntakeResult } from "./capabilities/pr-intake.js";
export { reviewChanges, type ReviewResult } from "./capabilities/review.js";
export { validateStructure } from "./capabilities/validate-structure.js";
