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
| `aiflux status` | Clear working-tree summary (staged / unstaged / untracked) | No (deterministic) |
| `aiflux validate structure` | Check repo structure vs. specs; emits violations, docs/test gaps, risk score | No (deterministic) |
| `aiflux arch check` | Enforce architecture tier/import rules from `aiflux.arch.json`; optional narration | No core; optional narration |
| `aiflux structure scaffold` | Generate a deterministic `STRUCTURE.md` skeleton (tree + exports + content hash) | No (deterministic) |
| `aiflux structure enrich` | Add prose to a skeleton *without changing any fact* (verified) | Yes (tier T1) |
| `aiflux structure validate` | Detect drift between a doc and the real tree; optional LLM review | No core; optional review |
| `aiflux change new` | Propose an OpenSpec change in an **isolated git worktree** | No (deterministic) |
| `aiflux change apply` | Report task progress for a change (worktree-aware) | No (deterministic) |
| `aiflux change pr` | Open a PR from the change branch (gated, dry-run by default) | No (deterministic) |
| `aiflux change archive` | Move a completed change into `openspec/changes/archive/` | No (deterministic) |
| `aiflux change drop` | Discard a change worktree + branch (no effect on main) | No (deterministic) |
| `aiflux commit` | Show status, draft a Conventional Commit message, optionally create the commit | Yes (tier T1) |
| `aiflux review` | Review a diff; escalates on security paths / large diffs / high risk | Yes (T2→T3/cloud) |
| `aiflux pr triage` | Classify a PR and draft a short plan | Yes (T2→cloud) |
| `aiflux chat` | Launches the pi agent harness exposing the full structured workflow as tools and slash-commands | Yes (tier T1→cloud) |
| `aiflux models` | List models reported by a provider | discovery only |

Global flags: `--config <path>` (default `aiflux.config.json`), `--provider <id>` (e.g. `mock`).
Offline flags for `commit`/`review`/`pr triage`: `--diff-file`, `--numstat-file`, `--repo`, `--ref`.

## Deterministic architecture enforcement

`aiflux arch check` reads `aiflux.arch.json` and verifies the repository against an explicit **tier
model** — exactly like the structure validator, the model never decides anything:

```bash
# Fails (exit 1) if a lower tier imports from a higher one, a package is missing src/index.ts, etc.
pnpm aiflux -- arch check --repo . --json

# Optionally hand the findings to a small local model for a human-readable summary
pnpm aiflux -- arch check --repo . --narrate
```

Tiers are ranked (`framework=0 < platform=1 < domains=2 < projects=3`, plus `cross-cutting=-1`).
The core rules:

- **no-upward-imports** — a package may only import its own tier or lower (`toLevel <= fromLevel`).
- **cross-cutting-dev-only** — shared dev tooling can't be a runtime dependency.
- **requires-src-index** — every package exposes a `src/index.ts` entry point.
- **requires-structure-doc** — packages ship a `STRUCTURE.md` (warning before release, error on release).
- **file-size-hard-limit** / **no-ts-nocheck** — hygiene limits enforced per source file.

The check emits an `ArchReport` with findings and a normalized `riskScore`, which feeds the same
escalation gates the LLM actions use.

## Structure docs: scaffold → enrich → validate

Documentation follows a **fact-preserving contract**. The deterministic core owns the facts (file
tree + public exports + a content hash embedded in the file); the local model is only allowed to add
prose around them.

```bash
# 1. Deterministic skeleton with an embedded structure hash + "status: deterministic" marker
pnpm aiflux -- structure scaffold --package packages/foo --repo . --write

# 2. Enrich with a small local model — the result is REJECTED and falls back to the skeleton
#    if any tree line or export is missing from the output (verified verbatim).
pnpm aiflux -- structure enrich --package packages/foo --repo . --llm --write

# 3. Validate: compares the embedded hash to the live tree to detect drift; if the doc is
#    enriched it can additionally ask the model to review wording.
pnpm aiflux -- structure validate --package packages/foo --repo . --json
```

Because the facts are hashed and checked in code, an enriched doc can never silently disagree with
the repository — drift is detected deterministically.

## Drop-safe OpenSpec change workflow

Changes are developed in an **isolated git worktree** under `.aiflux/worktrees/<name>` on a
`change/<name>` branch, so the main working tree is never touched and any change can be discarded
with zero residue. The four OpenSpec phases map to four commands:

```bash
# Phase 1 — propose: isolated worktree + branch + proposal/design/tasks/spec deltas
pnpm aiflux -- change new --name add-rate-limiter --title "Add rate limiter" \
  --summary "Protect the API." --capability "rate limiting"

# Phase 2 — apply: report how many tasks in the change are complete (reads the worktree copy)
pnpm aiflux -- change apply --name add-rate-limiter

# Phase 3 — PR: gated, dry-run by default (prints the gh command unless --execute is passed)
pnpm aiflux -- change pr --name add-rate-limiter --base main

# Phase 4 — archive: move the finished change into openspec/changes/archive/
pnpm aiflux -- change archive --name add-rate-limiter

# Or abandon it — removes the worktree and deletes the branch, main is untouched
pnpm aiflux -- change drop --name add-rate-limiter --force
```

`change new` refuses to scaffold directly on a protected branch unless a worktree is used, and
`change pr` is gated through the same tool-deny policy as every other action.

## Understanding status and committing

`aiflux` is explicit about what git sees, so a draft never hides the real state of the tree:

```bash
# Just inspect the working tree
pnpm aiflux -- status --repo .

# Draft a message for STAGED changes (does not commit)
pnpm aiflux -- commit --repo .

# Stage everything first, then draft
pnpm aiflux -- commit --repo . --all

# Stage everything and actually create the commit
pnpm aiflux -- commit --repo . --all --commit
```

Behavior that makes it usable:

- **Status first.** Every `commit` run prints the staged / not-staged / untracked breakdown before
  doing anything, so you always see what will (and won't) be included.
- **No empty hallucinations.** If nothing is staged, `commit` stops with a clear message and a
  non-zero exit code instead of asking the model to invent a message from an empty diff.
- **Dry-run by default.** Without `--commit`, it prints the proposed message and the exact
  `git commit -m '…'` command — nothing is written. Add `--commit` to create the commit, `--all` to
  stage first.

## Interactive agent (chat)

`aiflux chat` launches the [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) agent
harness (a full TUI: sessions, model switching, streaming, tool rendering) wired to aiflux. It is a
**complete harness over the structured workflow**: every deterministic capability is exposed to the
agent both as an LLM-callable **tool** and as a direct **slash-command**. The model can narrate and
call tools, but **the tools themselves run real, deterministic capabilities** — the model never
decides structure.

aiflux registers its tiers as native pi providers derived from `aiflux.config.json`: the local
OpenAI-compatible endpoint (`openai-completions`) and the cloud Anthropic endpoint
(`anthropic-messages`). The harness boots on the local `t1` model.

```bash
# Interactive TUI (local model; switch models in-session with Ctrl+P / "/model")
pnpm aiflux -- chat --repo .

# Boot a specific model (supports provider/id and `:thinking` shorthand)
pnpm aiflux -- chat --model lemonade/Qwen3-Coder-Next-GGUF

# Single-shot / embeddable ("print mode") — send one prompt and exit
pnpm aiflux -- chat --print "summarize how routing works"

# Machine-readable single-shot
pnpm aiflux -- chat --print "hi" --json
```

The agent can call these tools (or you can invoke the matching slash-command directly inside the
harness):

| Tool | Slash-command | Runs |
| --- | --- | --- |
| `aiflux_status` | `/status` | working-tree summary (staged / unstaged / untracked) |
| `aiflux_validate_structure` | `/validate` | structure vs. specs (violations, gaps, risk) |
| `aiflux_arch_check` | `/arch` | architecture tier / import-rule check |
| `aiflux_draft_commit` | `/commit` | draft a Conventional Commit for staged changes (dry-run) |
| `aiflux_review` | `/review` | review staged changes |

All five capabilities are deterministic: `/status`, `/validate` and `/arch` make zero model calls;
`/commit` and `/review` route through the configured tier (local `t1`, escalating to `cloud` when the
local inference server is unavailable) — so the agent stays offline-first and only reaches the cloud
when it has to.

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
    arch-rules.ts           #   tier model + import-rule resolution
    arch-check.ts           #   deterministic architecture enforcement
    skeleton.ts             #   STRUCTURE.md skeleton + content-hash/drift
  templates/
    structure.ts            # local-AI enrich/validate prompt contracts
  router/router.ts          # tier/provider selection + escalation gates
  providers/                # symmetric provider layer
    types.ts mock.ts openai-compat.ts anthropic.ts registry.ts
  capabilities/             # the agent actions
    context.ts commit.ts review.ts pr-intake.ts validate-structure.ts git.ts
    arch.ts                 #   arch-check capability (+ optional narration)
    structure-doc.ts        #   scaffold / enrich / validate STRUCTURE.md
  workflow/
    change.ts               # drop-safe OpenSpec change workflow (new/apply/pr/archive/drop)
  cli/cli.ts                # commander CLI
  index.ts                  # public API
```

`aiflux.arch.json` declares the tier model and rules; `aiflux.config.json` declares providers,
tiers, per-action routing, gates, and token budgets.

## Development

```bash
pnpm typecheck   # tsc --noEmit
pnpm lint        # biome check
pnpm test        # vitest run
pnpm format      # biome format --write
```

The deterministic core and router are covered by unit tests; capabilities are tested end-to-end
against the offline mock provider, so the full suite runs without any network or inference server.

## Continuous integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every push and pull request: it installs with a
frozen lockfile, then runs **typecheck → lint → test → build** and an offline CLI smoke test. All steps
are deterministic and require no inference server or network access.

## License

MIT
