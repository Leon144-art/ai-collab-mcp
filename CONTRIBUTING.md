# Contributing to AI Collab MCP

**English** | [简体中文](CONTRIBUTING.zh-CN.md)

Feedback, bug reports, feature suggestions, and pull requests are welcome during Beta. Use the repository [Issues](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) forms for bugs and feature requests. For privilege escalation, credential exposure, or private-turn leaks, follow the [Security Policy](SECURITY.md) instead of opening a public issue.

## Local Development

Check local status and remotes first with `git status --short --branch` and `git remote`. Reuse an appropriate branch when available; if there are uncommitted changes or diverged history, [verify your baseline](docs/development.md#verifying-the-baseline) first.

When contributing from a personal fork with the upstream repository configured as `upstream`, start new work from its `main` branch:

```sh
git fetch upstream && git switch --no-track -c fix/result-index upstream/main
```

Adjust remote and branch names as needed (for a direct clone, replace `upstream` with `origin`).

For documentation-only edits, check links, anchors, examples, and `git diff --check`. For code changes, use Node.js 22+ and run `npm ci --ignore-scripts` in an isolated clone or git worktree. Building replaces `dist/` in the working directory—avoid overwriting a directory actively used by your daily MCP client. Tests use temporary state and mock CLIs and require no real model accounts.

Select targeted tests from the [Change Map](docs/development.md#change-map), adding cross-module tests when interfaces change. For example, after modifying result indexing:

```sh
./node_modules/.bin/tsc && node --test test/result-view.test.mjs
```

See [Choosing Test Scope](docs/development.md#choosing-test-scope) for view, runtime bundle, and full regression criteria. Note in your PR what was verified locally and what is left for CI.

## Submitting Changes

1. Keep each change focused on a single problem. When adding a platform, keep CLI differences inside its adapter and preserve existing platform and legacy session behavior.
2. Add reproducible tests for behavior changes. Permission changes must cover both allow and deny paths. Never commit real configs, personal observations, or chat records into fixtures.
3. Organize commits by independent purpose. Review staged changes with `git diff --cached` and `git diff --cached --check`. Sync user-visible changes with [documentation and changelog](docs/development.md#documentation-and-changelog).
4. Review the commit set, push your branch to your fork (or authorized remote), and open a PR against `main`. Fill out the [PR template](.github/PULL_REQUEST_TEMPLATE.md) with motivation, verification results, and unverified areas. Include call counts, I/O volume, or latency deltas when performance is affected, and distinguish mock tests from real native client runs.
5. Check CI status on your latest commit. If feedback or CI failures arise, reproduce locally, add coverage, and update the PR. Plain documentation edits may skip CI—list the checks you ran manually.

This project is licensed under the [Apache License 2.0](LICENSE). When adding third-party code or assets, document the source and license and preserve required notices.
