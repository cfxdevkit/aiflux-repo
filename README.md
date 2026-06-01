# AIflux

**Local-first, low-token repository management agent.**

AIflux is a small, deterministic-first agent for repository maintenance. It validates that a
codebase matches its specs, drafts commit messages, reviews diffs, and triages pull requests —
routing each task to the **smallest capable model** (three local tiers + a cloud escape hatch)
and keeping token usage low *by construction*.

The design principle: **the model never decides structure — it only narrates a deterministic
report.** All the facts (diff stats, spec alignment, security-path gates, risk score) are computed
by pure, testable code. The LLM is handed a pre-digested, compact context.

> This is the isolated reference implementation. Once stable, it is applied to the main monorepo.

---

## Why

- **Deterministic core, no LLM required.** `validate structure`, diff parsing, glob/policy gates, and
  the structure oracle run with zero model calls and are fully unit-tested.
- **Smallest-model routing.** Each action declares a base tier; explicit, auditable gates escalate
  only when needed (security paths touched, large diffs, high structural risk, or local unavailable).
- **Symmetric providers.** Local (Lemonade, OpenAI-compatible) and cloud (Anthropic) are peers chosen
  by policy — cloud is a first-class fallback, never a hard-coded special case.
- **Low token budget.** Context is assembled from facts, not raw repo dumps; per-action input/output
  caps are configured, not guessed.

## Install & build

```bash
pnpm install
pnpm build
```

Requires Node >= 24 and pnpm.

## Quick start (offline, no inference server needed)

Every model-backed flow works offline with the deterministic `mock` provider:

```bash
# Validate repo structure against OpenSpec-style specs (no model)
pnpm demo

# Draft a commit message for staged changes (mock provider)
pnpm aiflux -- --provider mock commit

# Review a diff read from a file
pnpm aiflux -- --provider mock review --diff-file changes.diff --numstat-file changes.numstat

# Triage a PR
pnpm aiflux -- --provider mock pr triage --title "Add feature X"
```

## Commands

| Command | Description | Uses a model? |
| --- | --- | --- |
| `aiflux validate structure` | Check repo structure vs. specs; emits violations, docs/test gaps, risk score | No (deterministic) |
| `aiflux commit` | Draft a Conventional Commit message for staged changes | Yes (tier T1) |
| `aiflux review` | Review a diff; escalates on security paths / large diffs / high risk | Yes (T2→T3/cloud) |
| `aiflux pr triage` | Classify a PR and draft a short plan | Yes (T2→cloud) |
| `aiflux models` | List models reported by a provider | discovery only |

Global flags: `--config <path>` (default `aiflux.config.json`), `--provider <id>` (e.g. `mock`).
Offline flags for `commit`/`review`/`pr triage`: `--diff-file`, `--numstat-file`, `--repo`, `--ref`.

## How routing works

`aiflux.config.json` maps each **action** to a base **tier**, plus ordered **escalation gates**:

```jsonc
"review": {
  "tier": "t2",
  "escalate": [
    { "when": "security_path_touched", "tier": "t3" },
    { "when": "diff_lines > 800",       "tier": "t3" },
    { "when": "oracle_risk > 0.7",      "tier": "t3" },
    { "when": "local_unavailable",      "tier": "cloud" }
  ]
}
```

Gates are evaluated by a tiny, explicit evaluator (not a general expression engine). Each tier points
at a `{ provider, model }`. When `local_unavailable` fires, the router transparently selects the cloud
tier — a provider can never silently disappear.

## Architecture

```
src/
  config.ts                 # config schema + loader
  core/                     # deterministic, pure, LLM-free
    glob.ts                 #   minimal glob matcher
    policy.ts               #   security-path / branch / tool gates
    diff.ts                 #   numstat + unified-diff parsing
    specs.ts                #   OpenSpec-style spec parsing
    repo-facts.ts           #   package / file inventory scan
    structure-oracle.ts     #   spec↔repo alignment + risk score
  router/router.ts          # tier/provider selection + escalation gates
  providers/                # symmetric provider layer
    types.ts mock.ts openai-compat.ts anthropic.ts registry.ts
  capabilities/             # the agent actions
    context.ts commit.ts review.ts pr-intake.ts validate-structure.ts git.ts
  cli/cli.ts                # commander CLI
  index.ts                  # public API
```

## Development

```bash
pnpm typecheck   # tsc --noEmit
pnpm lint        # biome check
pnpm test        # vitest run
pnpm format      # biome format --write
```

The deterministic core and router are covered by unit tests; capabilities are tested end-to-end
against the offline mock provider, so the full suite runs without any network or inference server.

## License

MIT
