# AI Collab MCP Development Conventions

**English** | [简体中文](AGENTS.zh-CN.md)

Applies to maintenance tasks in this repository. During live collaborations, share only task-specific materials—do not paste these maintainer conventions into delegated prompts.

## Getting Started

- Distinguish discussion, inspection, and implementation. Keep discussions and assessments read-only. Before writing, check repository root, current branch, worktrees, and existing changes, and protect the user's staging area and uncommitted work.
- At the start of a new development cycle, fetch the target remote and [verify the baseline](docs/development.md#verifying-the-baseline). Reuse recent checks within the same task. For local-only, remote-less, or offline work, proceed from the confirmed local baseline. Fetching does not grant merge, rebase, or push authorization.
- When multiple people or AI agents work in parallel, agree on file ownership, shared interfaces, and verification responsibilities up front. Re-read overlapping areas before editing and test integration boundaries afterward.
- Daily clients may run `dist/server.js` directly from a worktree, and `npm test` rebuilds `dist/`. Build in an isolated development worktree—never overwrite a live runtime or point dev builds at daily task directories.
- Pick one entry point from the table below and follow headings to definitions and adjacent tests. Expand scope only when evidence is insufficient; avoid reading the entire README, all adapters, logs, or old sessions upfront.

| Current Task | Primary Entry |
| --- | --- |
| Installation, tool parameters, troubleshooting | [Quick Start](README.md) or the relevant section of [Tool Reference](docs/reference.md) |
| Editing code, choosing tests, adding a platform | The matching row in the [Change Map](docs/development.md#change-map) |
| Collaboration goals, roles, material sharing | The matching stage in [Information Boundaries](docs/collaboration-workflow.md); check local `guidance/` only when calibrating platform observations |
| Interactive client work | Current status and acceptance criteria in the [Interactive Collaboration Plan](docs/interactive-collaboration-plan.md); verify existing capabilities first |

## Proactive Delivery Planning

- Before merging, apply the [versioning rules](docs/development.md#versioning) to the whole batch. During beta, fixes normally bump the patch and features or breaking changes bump the minor. Flag migration needs. After an authorized bump, sync from `package.json` with `npm run version:sync`, run `npm run version:check` and update both unreleased changelogs. Tagging and publication require separate authorization.
- Plan commits around independently verifiable, revertible units before coding. For multi-part changes, briefly note groupings, order, and verification per group; handle single small changes directly and adjust boundaries when requirements expand.
- Check diffs and tests at each deliverable milestone. When local commit authorization is granted, inspect staged changes by group and commit without waiting for reminders. Without authorization, leave edits unstaged and propose commit groupings and titles upon delivery. Never treat a plan as execution permission.
- Evaluate merge timing once a feature is independently verifiable. Merge standalone feature branches with `git merge --no-ff` by default to preserve branch history; choose appropriate strategies for other cases without fixing branch names or counts. Never squash or rewrite history without explicit authorization.
- Keep unrelated changes separate, never clear the staging area, and never auto-stash. Committing, merging, pushing, releasing, and replacing installed runtimes each require separate authorization. See [Git Workflow](docs/development.md#git-workflow).
- Report changes, verification results, and unverified areas on delivery. Include branch and short hashes for commits. After pushing, [verify remote and CI](docs/development.md#pushing-and-ci); after updating a [daily runtime](docs/development.md#updating-the-daily-runtime), note whether clients have reloaded it. Call out any sync gaps between worktrees, live runtimes, or subsequent phases.

## Implementation & Verification

- Keep shared logic capability-driven; isolate platform commands, event parsing, and version differences inside adapters. Models are chosen by the user—keep discovery, authorization, and selection separate. Never edit, redirect, or bypass external model policies on the user's behalf.
- Pass only materials required for the current turn. Distinguish prompt conventions, programmatic enforcement, and verified native permissions. Preserve sender, recipient scope, and conversation ownership; never label AI output as user input.
- Viewing records, switching views, and progress updates must not trigger extra model calls. Any new file reads, persistent processes, caches, or polling must document triggers, bounds, and costs, and verify behavior when disabled.
- Choose tests by [impact scope](docs/development.md#choosing-test-scope) and add integration cases across modules. Reuse valid results from the current turn or CI. Run full `npm test` locally only when targeted tests cannot cover key risks or full verification is explicitly requested, and explain why. Default to mock CLIs and temporary state; real invocations, account operations, and global config changes require explicit authorization.
- Sync affected docs and tests. Before delivery, audit the full change set against [Documentation and Changelog](docs/development.md#documentation-and-changelog), recording user-visible changes under `Unreleased` in `CHANGELOG.md` (and `CHANGELOG.zh-CN.md`). Keep detailed rules in one authoritative place and link from other entry points.
