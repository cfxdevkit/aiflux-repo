# AIflux repository-management agent — dev + smoke-test container.
#
# Focused on the repo-management trunk: OpenSpec change/PR workflow, GitNexus
# code-graph navigation (blast-radius / dependency reasoning), the PR lifecycle,
# and — next — mem0 episodic memory.
#
# OpenSpec and GitNexus run via `npx`, so they need no global install here; they
# are pinned per-repo through package.json / pnpm. mem0 is added as a project
# dependency (JS SDK), not baked into the image.
FROM mcr.microsoft.com/devcontainers/typescript-node:24-bookworm

# ripgrep + jq back the deterministic capabilities and the smoke checks.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ripgrep jq \
    && rm -rf /var/lib/apt/lists/*

# pnpm is pinned via package.json "packageManager"; corepack activates it.
RUN corepack enable
