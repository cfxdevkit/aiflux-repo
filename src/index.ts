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
export {
  destructiveCommandReason,
  isProtectedBranch,
  isToolAllowed,
  touchesSecurityPath,
} from "./core/policy.js";
export { type PackageFact, type RepoFacts, scanRepoFacts } from "./core/repo-facts.js";
export {
  type ArchRule,
  ArchRules,
  type ArchRulesDoc,
  loadArchRules,
  type TierDef,
  type TierResolution,
} from "./core/arch-rules.js";
export {
  type ArchFinding,
  type ArchReport,
  runArchCheck,
} from "./core/arch-check.js";
export {
  computeTreeHash,
  detectDrift,
  type DriftResult,
  embedMetadata,
  needsEnrichment,
  readEmbeddedHash,
  readStatus,
  renderStructureSkeleton,
  type SkeletonInput,
  type StructureStatus,
} from "./core/skeleton.js";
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
export { draftCommit, sanitizeCommitMessage, type CommitResult } from "./capabilities/commit.js";
export {
  AgentSession,
  type AgentSessionOptions,
  CHAT_SYSTEM,
  type ChatReply,
} from "./capabilities/chat.js";
export {
  type AifluxExtensionDeps,
  createAifluxExtension,
  formatArch,
  formatChangeStatus,
  formatCommit,
  formatNewChange,
  formatRecall,
  formatReview,
  formatStatus,
  formatStructure,
  formatTriage,
  resolveShortcut,
} from "./agent/pi-extension.js";
export { createMemoryStore } from "./memory/store.js";
export {
  type MemoryRecord,
  type MemoryStore,
  type RecallOptions,
  type RememberOptions,
  nullMemoryStore,
} from "./memory/types.js";
export {
  deriveOpenAiBaseUrl,
  type PiProviderPlan,
  type PlannedPiProvider,
  planPiProviders,
} from "./agent/pi-providers.js";
export {
  type GitStatus,
  gitCommit,
  gitCurrentBranch,
  gitNumstat,
  gitStageAll,
  gitStatus,
  gitUnifiedDiff,
  isGitRepo,
} from "./capabilities/git.js";
export { intakePr, type PrIntakeResult } from "./capabilities/pr-intake.js";
export {
  classifyPr,
  formatPrDigest,
  formatPrQueue,
  listOpenPrs,
  type PrCategory,
  type PrClassification,
  type PrRisk,
  type PrSource,
  type PullRequestSummary,
} from "./capabilities/pr-ingest.js";
export { reviewChanges, type ReviewResult } from "./capabilities/review.js";
export { validateStructure } from "./capabilities/validate-structure.js";
export { type ArchCheckInput, type ArchCheckOutput, checkArch } from "./capabilities/arch.js";
export {
  enrichStructureDoc,
  type EnrichResult,
  scaffoldStructureDoc,
  type ScaffoldResult,
  validateStructureDoc,
  type ValidateDocResult,
} from "./capabilities/structure-doc.js";
// Templates (local-AI enrich/validate contract)
export {
  buildEnrichPrompt,
  buildValidatePrompt,
  type LlmValidation,
  parseValidation,
} from "./templates/structure.js";
// Workflow
export {
  applyChange,
  type ApplyChangeResult,
  archiveChange,
  type ArchiveChangeResult,
  type ChangeInput,
  type ChangeOptions,
  type ChangeTask,
  createChangePr,
  dropChange,
  newChange,
  type NewChangeResult,
} from "./workflow/change.js";
