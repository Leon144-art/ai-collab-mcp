# Development Guide

**English** | [简体中文](zh-CN/development.md)

Run commands from the repository root. Review delivery conventions in [AGENTS.md](../AGENTS.md) first, then use the Change Map below. See [Tool Reference](reference.md) for runtime parameters.

## Runtime Boundaries

- `server.ts` validates MCP requests and handles wait/response formatting. `Manager` coordinates start, follow-up, cancel, and recovery locally. Disconnecting while waiting stops only that read; background workers run independently. Every write path must go through the same validation and task lock.
- `task.json` in `Store` persists task state and turn links. Continuations are reserved under lock before launch; workers re-verify model policy before spawning CLIs and check revocation during execution. `.closed-v1` caches finished task IDs and timestamps for fast inventory and duplicate-ID prevention. Markdown exports, web views, and MCP summaries are derived artifacts—never used for authorization or continuation checks.
- Platform manifests describe integrated capabilities. `settings.ts` resolves CLI binaries once for model discovery, effort probing, and execution. Shared layers validate capability combinations; adapters own native flags, sandbox options, and event parsing. New platforms must not borrow another platform's probe commands.
- The bundle splits server, worker, record exporter, viewer, and native drivers into separate entry points. The read-only viewer launches on demand and subscribes independently. Native views are driven per task by workers over each platform's own channel.

## Change Map

Paths below are relative to `src/` unless prefixed with `scripts/` or `guidance/` (at repo root). The verification column lists `test/<name>.test.mjs` targets. Start from the relevant symbol and callers; expand across interfaces only as needed.

| Change Area | Start In | Prioritize Tests |
| --- | --- | --- |
| MCP schemas, parameters, responses | `server.ts` registrations, `manager.ts` schemas, `types.ts`, `responses.ts` | `mcp`, `manager` |
| Compact metadata queries and candidate bounds | `task-query.ts`, `recent.ts`, `Store.activeCandidates`, `Store.recordActive` | `task-query`, `mcp`, `agy-replay` |
| Model tool preferences and scope | `permission-defaults.ts`, `card-defaults.js`, `replay-defaults.js`, `replay.ts`, `Manager.startNew`, `Manager.previewCardTurn`, `inline.ts` | `card-approvals`, `permissions`, `inline`, `agy-replay` |
| Card requests, one-time decisions and worker review | `permission-draft.ts`, `card-approvals.ts`, `worker-approval.ts`, `providers/agy-acp.ts`, `providers/claude-review.ts`, `providers/codex-app.ts`, `inline-server.ts`, `inline.ts`, `card-sync.js`, `inline.html` | `card-approvals`, `permissions`, `inline` |
| User permission limits, pre-launch & runtime checks | `model-policy.ts`, `task-capabilities.ts`, `manager.ts`, `worker.ts`, native drivers | `model-policy`, `task-capabilities`, `native-view` |
| History scopes, archiving, cleanup | `settings.ts`, `history.ts`, `store.ts`, `scripts/history.mjs` | `history`, `records`, `portable` (temp state only) |
| Codex App Server, native sidebar, live steering | `providers/codex-app.ts`, `providers/codex-sidebar.ts`, `steer.ts`, `worker.ts` | `codex-app`, `session-controls` |
| 5-second send undo & immediate send | `send-grace.js`, `composer.html`, `session-panel.html`, `inline.html` | `send-grace`, `inline` |
| Codex & Antigravity sidebar replay | `replay.ts`, `replay.html`, `replay-client.js`, `replay-organizer.js`, `replay-motion.js`, `replay-projects.ts`, `replay-pane.js`, `inline-server.ts`, `history-bin.ts`, `history.ts` | `agy-replay`, `history`, `inline` |
| Subprocess env, CLI probing, diagnostic redaction | `cli-environment.ts`, `diagnostics.ts`, `worker.ts`, `providers/index.ts` | `boundaries`, `native-view`, `effort`, `antigravity` |
| Inline collaboration cards, live sync, card interjections | `inline-server.ts`, `inline.ts`, `inline.html`, `inline-format.ts`, `Manager.continueFromCard` | `inline`, `mcp`, `bundle` |
| Task creation, resumption, concurrency, cancel, recovery | `manager.ts` (`start` / `followup` / `cancel`), `store.ts`, `worker.ts` | `manager`, `sessions` |
| Message origin, target, turns, read-only scope | `routing.ts`, `Manager.followup`, `Store.read`, `viewer.ts` (`choose` / `send`) | `manager`, `mcp`, `bundle`, `session-controls` |
| Waiting, long answers, selective retrieval | `task-wait.ts`, `result-view.ts`, `Manager.get` | `task-wait`, `result-view`, `mcp` |
| Model selection, config, reasoning effort | `model-config.ts`, `effort.ts`, `settings.ts` | `model-config`, `effort` |
| Model disabling, revocation, mid-run stop | `model-policy.ts`, `manager.ts`, `worker.ts` | `model-policy`, `manager`, `bundle` |
| Capability declarations, permissions, launch flags | `platforms.ts`, `task-capabilities.ts`, `providers/index.ts`, target adapter | `platforms`, `task-capabilities`, `manager` or provider test |
| Native session controls | `session-controls.ts`, `providers/session-*.ts` | `session-controls`, `bundle` |
| Initiator guidance & lazy observations | `guidance.ts`, root `guidance/` | `guidance`, `mcp` |
| Local records & export | `records.ts`, `Store.write`, `task-details.ts`, root `scripts/export-records.mjs` | `task-details`, `records`, `manager` |
| Independent sessions, effort, compaction UI | `operator-session.ts`, `session-panel.html`, `Manager.startFromUser` / `compactFromUser` | `interact`, `session-controls`, `model-config` |
| User entry, takeover, queue, private turns, notices | `interact.ts`, `Store.checkControl`, `Manager.continueFromUser`, `routing.ts` (`publicTurn`), `composer.html` | `interact`, `manager`, `bundle` |
| View defaults, process reuse, SSE push | `view-defaults.ts`, `view-client.ts`, `viewer.ts` | `mcp`, `bundle` |
| Replay, detail permissions, file activity | `viewer.ts` (`Feed`), `view-data.ts`, `viewer.html` | `view-history`, `bundle`, `interact`, `viewer` |
| Card, replay, and web math rendering | `markdown-core.mjs`, `temml.mjs`, `inline-markdown.mjs`, `view-markdown.mjs`, root `scripts/build.mjs` | `inline`, `agy-replay`, `viewer` |
| Tool traces, page layout, typography | `harness.ts`, `viewer.html`, `view-appearance.ts`, `view-*.mjs`, `view-style.css` | `viewer`, `bundle` |
| Native UI views | `native-view.ts`, `providers/*-native.ts`, `native-terminal.ts` | `native-view`, `antigravity` |
| [Versioning](#versioning), manifest sync and handshakes | `scripts/version.mjs`, `scripts/build.mjs`, `version.ts`, `inline.html` | `version`, `locale`, `portable` |
| Build, dependencies, portable bundle | `scripts/build.mjs`, `scripts/package-runtime.mjs`, `scripts/client-config.mjs`, `scripts/compact.mjs` | `portable`, `bundle`, dependency-free check |

Active public inline replies keep the first 8,192 UTF-16 code units in task metadata. The worker appends overflow to a temporary `preview.bin` on existing progress ticks. Sync uses the visible cursor and skips folded tails. On completion, discard the draft and use the final result.

Prompts and context totaling over 8,192 UTF-16 code units are written once to `material.json`. In detailed capture mode, tool inputs/outputs ≥ 512 code units append at most once each to a per-turn `tools.bin` capped at 2 MiB; revised, oversized, or failed appends stay inline in `task.json`. Data is written before atomically replacing indexes so unreferenced tails are never replayed. Legacy formats and small tasks need no migration. Back up, restore, and export by task directory.

Each selected conversation watches only its tail turn. Every 8th turn, after launch succeeds, `.tail-v1` is updated in the root task directory containing only that turn's task ID. Opening by an early ID validates conversation membership and reciprocal links before walking remaining turns; missing or corrupt hints fall back to forward link traversal and rebuild the checkpoint after at least 8 hops. `.tail-v1` is display-only—never used for resumption or authorization—and opening from the tail skips lookup. Replay walks backward in pages of up to 8 turns or 131,072 UTF-16 code units of Q&A/errors (keeping any single large turn intact), reading at most one extra turn to test page fit. Detail endpoints reuse existing credentials while checking conversation, turn, and private-turn boundaries. File activity parses stored tool parameters only when expanded and never accesses listed paths.

Active public Codex App Server turns accept mid-turn interjections on demand via a per-turn random local IPC endpoint (Unix domain socket in a private directory on Unix; named pipe on Windows), processing at most one delivery at a time and cleaning up on exit with zero extra polling. Records and cards display only confirmed in-turn interjections and never expose endpoint keys. First-time sidebar group creation uses its own lock separate from the task launch lock.

User interaction runs separately via `viewer.js --interact`, loading `interact.js`, `composer.html`, and `session-panel.html` only in that mode. Creating a new session adds only explicitly created tasks to the current window. Opening the session panel reads local policy and capabilities; effort levels are probed only after selecting a model (reusing config cache). The read-only MCP viewer exposes no write routes. Each interactive session runs one local process watching at most 8 conversation tails; queuing reuses file-change events with bodies kept in memory, and takeover markers coordinate under the same task lock. Server and interactive entries share build chunks—always replace `dist/` as a whole, never copy a single entry script.

### Interface languages

Keep both languages together in first-party UI code. Use `ui('Chinese label', 'English label')` for labels, and `{{Chinese label|English label}}` for static HTML text and attributes. In HTML scripts, pass two string literals or template literals. Keep expressions free of side effects. The build selects the variant before adding external renderers or user content. Use stable identifiers for comparisons and routing. Preserve original messages, paths, code and tool data.

`locale.ts` resolves the server fallback once. `server.ts` reads initialization metadata before tool discovery. Per-call overrides use async context only when the language differs. The viewer reuses one socket per state directory and language.

`scripts/ui-templates.mjs` compiles fixed-language templates and an automatic variant. `src/card-locale.js` uses the existing `ui/initialize` response to select the language before controls are created. Only static labels and attributes are processed. The page passes the locale in existing app calls. Each resource read loads one template and the shared offline renderer. History bundles navigation and the shared model defaults form at build time. It omits the live next-turn editor. Language selection adds no polling, file probes or model calls. Run `locale`, `agy-replay` and the affected surface tests. Verify that live and replay pages load in both fixed languages and in automatic mode. Track page size when investigating performance. Base any hard cap on a documented or reproduced host constraint.

### Metadata query cost

Keep the legacy no-argument list compatible. Metadata queries bypass inventory, model discovery and saved prompt loading. A launch atomically replaces `.active-v1` under the existing lock using the current admission list plus the new ID. Check at most eight task snapshots. With no hint, stop after 16 entries or eight candidates and flag overflow. Workers never write this hint on progress. Scheduling and conflict detection still use authoritative inventory.

Reuse the history index reader for recent queries. Read one 32 KiB window, check up to 20 roots, skip tail resolution for root-only fields and stop after eight links from a verified checkpoint. Read a local title override only when needed. Task snapshots can contain answers. Never return them through the field selector. Missing data must not cause a directory scan or an uncertain zero.

### Permission panel acceptance criteria

- **Layout.** Keep labels left and values right. Separate scope from workspace, approvals and tools. Show each setting once, with an explanation on demand when live approvals are unavailable. Keep the conversation and send controls reachable.
- **Visual checks.** Inspect the built card in English and Chinese, light and dark, at 320 px and a normal desktop width. No horizontal overflow, clipped labels or overlapping actions. Verify visible keyboard focus and reduced motion.
- **Menus.** Check the highlight on both sides of each row, including inside animated disclosure panels. Verify repeat-click, outside click, Escape, Tab, arrow keys and selection. The menu must stay inside the viewport and clear its trigger.
- **Behavior.** Opening controls sends nothing. An edit cancels the send countdown and saves only the requested changes. Test an AI continuation without a card message, a reopened card, one-turn reset, persistent settings, stale edits and undo during approval. Replay cannot send or approve.
- **Storage.** `permission-draft.ts` atomically replaces the current turn’s local `.next-permissions.json` under the task lock. It contains a revision and optional settings, including requested paths. Undo retains only the revision. Writable live cards read it on attach, refresh or a sibling update. A continuation checks it before approval and again under lock, then clears it after launch. No history walk, model call or extra subscription. Text fields coalesce edits for 350 ms.
- **Model defaults.** New launches and interactive previews read one file in `.model-defaults-v1/` by platform and resolved ID. Ordinary continuations and idle waits skip it. In history, opening **Model defaults** sends one `replay_event` with the list key. Read the bounded policy (64 KiB) and at most one model file. Return enabled IDs only on initial load. Switching models rechecks policy and reads just the selected preference. No history scan, CLI probes or subscriptions. Use `replay_manage` to recheck policy under the store lock and save through `permission-defaults.ts` with the same revision check as a live card. Test empty history, stale edits, same ID across providers, policy changes, explicit overrides and consent.
- **Sync control.** Check click, drag in both directions, arrow keys and the settings switch. Use a single stepped animation for the idle digits. Shorten the final wait to the remaining time. No extra timer, subscription or per-second RPC.
- **Idle cost.** Check one outstanding wait per visible live card. Test recognized panels, manual override, 35-second idle pause, hiding and teardown. A healthy watcher lets idle pinned cards wait 20 seconds instead of 12. Check that an unchanged wait reads no body or permission data. See [MCP Apps display modes](https://github.com/modelcontextprotocol/ext-apps/blob/main/src/generated/schema.ts) and the [card defaults](reference.md#inline-collaboration-cards).
- **Stop and sync.** Bind two cards to the same live turn. Queue a reply on one and stop from the other. Verify a single request, a shared final state, no follow-up and no added polling. Stale clicks and read-only views cannot stop a turn. Check the responder and silent delivery hints in both languages.

### Sidebar Replay and Math Typesetting

- **Entrypoint discovery**: `inline-server.ts` registers replay metadata after client initialization. Local Codex App Server connects as `codex-mcp-client` without advertising UI extensions, so the server emits [OpenAI global entrypoints](https://developers.openai.com/plugins/build/extensions#sidebar-apps) (`openai/ui.entrypoints`) for that client name (the CLI may share the name; whether to show an entry is up to the host). [Antigravity](antigravity-replay.md) keeps its dual-capability check. Neither client names nor capabilities authenticate a human user.
- **Access boundaries**: `replay_collaboration` and `replay_event` are app-only. Lists and details return via `_meta`. Keep navigation read-only. Use the separate app-only `replay_manage` for local history changes and model preferences. Neither endpoint can send messages, subscribe to live updates or use live card keys. Replay and live cards each keep independent 32-entry binding maps, and child workers remain blocked. Connect only to trusted local hosts.
- **Read bounds**: Discovering the entrypoint reads zero history. Recent and Archived read up to 32 KiB of the Markdown index and check at most 20 candidates per page. Trash enumerates its own folder names on demand and reads at most 20 root turns per page. Opening or archiving a conversation locates its tail (older threads without `.tail-v1` may traverse links without writing checkpoints). History pages up to 4 turns at a time (keeping up to 16 turns mounted) and reads 8,192 UTF-16 code units per body page. An expanded reply can fetch up to eight pages per request. Idle pages use zero polling, file watchers, or extra ports.
- **Project labels.** Each list page reads the scope’s optional `.replay-projects-v1.json` and checks one optional `.replay-v1.json` per candidate, four candidates at a time. Only explicit edits write these labels under the store lock. Browsing never backfills history. Test cross-page grouping, duplicate directory names, moving into a collapsed group and restoring from trash. Absolute paths are requested only when opening the location dialog.
- **Motion.** In a long project list, drag across headings and rows, scroll at the edge, cancel with Escape, and drop onto a collapsed project. Delay and reject a save to check the return path. Only a valid drop may send a move. Reverse a collapse mid-transition and switch tabs rapidly. Check the full transition at 320 px and on desktop, including reduced motion and a delayed first live snapshot.
- **Side pane.** On hosts with `aux_pane`, `pane_collaboration` returns an app-only session hint. An explicit click calls `pane_connection` for a fresh live binding. Returning releases its pending wait without stopping the worker. Keep approval tokens and live keys out of the reader. The pane shares the renderer, loads only on demand and has no separate polling loop.
- **History controls.** The archive marker lives on the index line. Keep both `.trash-v1` directories when moving a scope. Test restoration, busy tasks, changed files, rollback, wrong keys and expired or reused tickets with temporary fixtures. Preview only the selected chain or the entire bin on explicit request. Count file sizes without reading tool payloads. Send preview tickets only in app metadata. Recheck before moving directories under the shared lock and unlink only inventoried files after detaching them.
- **Math**: Inline cards and replay share self-contained assets. Temml ships inline and initializes lazily on the first formula with zero external script requests. Re-rendering on pagination reuses formula nodes whose position, source, and display mode are unchanged. The standalone web viewer still lazy-loads math chunks. Check both MCP views for code blocks, cross-page math and parse-error fallbacks.
- **Streaming Markdown.** `inline.html` reuses preview updates. `markdown-core.mjs` parses the loaded body. Test split syntax, repeated snapshots, external links before and after full loading, and card and replay sizes.
- **File references.** `file-reference.ts` parses paths and positions. `file-link.mjs` displays and copies them. Only an explicit, enabled request loads `open-reference.ts`. Test card bindings, path scope and private turns with a simulated editor. See [File references](reference.md#file-references).

## Git Workflow

For small changes, verify the baseline, edit, run [targeted verification](#choosing-test-scope), and review diffs. Branching, merging, pushing, and deploying each proceed as needed. Discussions and read-only checks use local info directly.

### Verifying the Baseline

Run `git status --short --branch`, `git diff --stat`, `git diff --cached --stat`, and `git worktree list` to identify existing changes and worktrees. Preserve unrelated work, check ownership on overlaps, and never auto-stash or reset.

At the start of a new cycle, confirm target remote and branch via `git remote` and `git branch -vv`, then fetch (assuming `origin` and local `main`):

```sh
git fetch origin && git rev-list --left-right --count main...origin/main
```

The left count is local-only commits; the right is remote-only commits. Fetching updates remote-tracking refs without altering your working tree or branch.

| Comparison | Action |
| --- | --- |
| Both zero | Proceed from current baseline. |
| Right non-zero only | Branch directly from confirmed `origin/main`, or fast-forward local `main` (`git merge --ff-only origin/main`) when authorized. |
| Left non-zero only | Verify ownership of local-only commits before deciding whether to build on or push them. |
| Both non-zero | Inspect `git log --left-right --oneline main...origin/main`, check conflicts and dependencies, and integrate only as authorized—avoid blind `pull` or overwrites. |

Reuse recent baseline checks within the same task; refresh after long gaps, parallel deliveries, or remote updates. For local-only, remote-less, or offline work, continue from the confirmed local baseline and note unverified remote state.

### Branches, Parallel Work, and Commits

1. **Choose a working directory.** Small fixes can stay on an appropriate branch. Use feature branches for independent review, phased delivery, or risk isolation, and dedicated git worktrees whenever changes affect the live runtime, need parallel builds, or span long sessions. New worktrees inherit committed history only—verify baseline if depending on uncommitted work.
2. **Plan commits.** Order by purpose and dependency, pairing code with its tests and doc updates. Separate unrelated fixes, refactors, or standalone docs (use `git add -p` when one file spans groups). Avoid unbuildable intermediate commits.
3. **Coordinate parallel work.** Agree on file/section ownership, shared interfaces, integration order, and verification splits up front. Re-read shared files after others edit them, never build or manipulate the index concurrently in the same directory, and test boundaries after integration.
4. **Review and commit.** Stage explicit files and inspect `git diff --cached --stat`, `git diff --cached`, and `git diff --cached --check`. Isolate your group if unrelated staged changes exist. Exclude credentials, personal policies, conversation records, logs, build artifacts, and `node_modules/`. Check `git log -1 --oneline` and remaining status after committing.
5. **Deliver.** Use concise conventional titles (`feat:`, `fix:`, `docs:`, etc.), preserve user authorship without adding AI co-author trailers, and note recommended merge targets and verification evidence once a group is ready.

This repository uses native Git. If `.git-project.json` is present, follow applicable `git project` rules; do not initialize it unnecessarily.

### Documentation and Changelog

Audit docs across the entire change set before merging (or before committing directly on `main`), updating only affected entry points (and keeping English and Chinese mirrors in sync):

- **User-visible changes**: Record under `Unreleased` in [CHANGELOG.md](../CHANGELOG.md#unreleased) (and [CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md)), noting applicability, defaults, existing-session impact, and reload/permission/migration steps. Pure internal refactors need not be listed.
- **Entry points & parameters**: Keep [README.md](../README.md) concise with top-level entry points and shortest usage; put detailed flags and boundaries in [Tool Reference](reference.md). Ensure [portable.md](portable.md) remains self-contained outside the source repo.
- **Documentation structure.** Separate client setup from recipient requirements. Give each recipient a peer section and each conversation tool its own heading. Document app-only tools separately. When adding a platform, check every comparison table, including unsupported capabilities. Match headings, examples, UI labels and links across both languages.
- **Phases & verification**: Update status in the [Interactive Collaboration Plan](interactive-collaboration-plan.md) when milestones change, distinguishing mock runs, live native client checks, and unverified items while keeping historical records intact.

### Versioning

Assess the whole batch before merging. Choose the largest change since the previous release. During the beta, `0.x.y` identifies the development series. Use a suffix such as `0.3.0-beta.1` only for an explicitly planned preview. Before updating the daily Beta runtime, compare its installed version with the proposed build. If user-visible behavior changed and the version would stay the same, propose at least a patch bump for the batch (e.g. `0.3.0` to `0.3.1`). Rebuilding or reinstalling the same changes keeps the version.

| Change | Beta | From 1.0 onward |
| --- | --- | --- |
| Docs, tests or internal refactoring with unchanged behavior | Usually keep the version | Usually keep the version |
| Compatible fix, performance improvement or minor visual polish | Patch, e.g. `0.2.1` | Patch |
| New recipient, backward-compatible feature or significant interaction change | Minor, e.g. `0.3.0` | Minor |
| Incompatible change to an existing integration | Minor with migration notes | Major with migration notes |

Check compatibility against tool inputs and results, permission defaults, operator configuration and the ability to read or resume existing sessions. For a breaking change, describe the affected users, previous behavior, migration steps and rollback limits in both changelogs. Move to `1.0.0` when these interfaces are stable and the project is ready to maintain backward compatibility.

1. **Select the version.** With approval to bump, edit only `version` in [package.json](../package.json). Run `npm run version:sync` to update `plugin.json` and both project entries in `package-lock.json`. Review the diff. These commands leave dependency versions and Git history alone.
2. **Verify.** `npm run version:check` is read-only. Regular and portable builds also check for drift before bundling. The MCP server, Codex session and compaction handshakes, card and replay app metadata and portable manifest use the same project version. Change UI resource revisions, protocol dates, policy schemas and third-party CLI versions independently. For changes to the version mechanism, run the `version` tests and the affected bundle or handshake checks.
3. **Track the release.** Keep changes under `Unreleased` with the planned version and no release date. Once publication is authorized, move those entries into a dated version section in both languages, leave an empty `Unreleased` section, and match the `vX.Y.Z` tag and GitHub Release to the verified commit. A version bump alone grants no permission to tag, push, publish or replace a daily runtime.

### Merging and Cleanup

Before merging, recheck the [target baseline](#verifying-the-baseline), source branch, and worktrees using `git log --left-right --oneline <target>...<source>` and `git diff --stat <target>...<source>`. Confirm everything to deliver is committed, review compatibility and tests, and merge only when authorized:

- **Standalone feature branches**: Default to `git merge --no-ff <feature-branch>` on the target branch so feature commits and branch topology stay visible via `git log --first-parent --oneline`.
- **Other cases**: Choose by commit graph and target conventions (e.g. `--ff-only` when syncing upstream with no local commits; verify conflicts and behavior when both sides moved).
- Follow explicit user instructions when given. Never squash, rebase, or rewrite history without authorization.

On conflicts, locate files via `git diff --name-only --diff-filter=U` and reconcile both intents line by line rather than picking one side wholesale. Even on clean auto-merges, verify shared assumptions around interfaces, defaults, and state schemas.

After merging, verify commit graph, actual diff, and status. Remember `git branch --merged` checks committed history only—before removing a worktree or branch (only when authorized), check for staged, unstaged, untracked, and ignored local data (`.state/`, `conversations/`, `guidance/`) and confirm no client, process, or collaborator still uses that directory.

### Pushing and CI

- **Before pushing**: Confirm push authorization, remote, and target branch. Inspect `git log --oneline --stat <remote>/<target>..HEAD` (and `git show` where needed) to ensure no sensitive files slipped in and back out. Follow target repo rules for PR vs. direct push.
- **Remote moved**: On non-fast-forward rejection, fetch and inspect divergence; never force-push or bypass branch protections.
- **After pushing**: Verify the remote branch commit and its [CI](#choosing-test-scope) status (untriggered, queued, passed, failed, cancelled). On failure, diagnose from the first real error and reproduce locally. Merging, releasing, and updating the daily runtime each require separate authorization.

## Development Environment and Verification

Node.js 22+. Each worktree keeps its own `node_modules/`, `.test-dist/`, and `dist/`, though env vars may still point at shared state. Daily client configs, logins, and model policies live outside the repository and are not isolated by worktrees.

### Choosing Test Scope

Default to the smallest test set from the [Change Map](#change-map) that covers your change, adding cross-module integration tests where interfaces meet. Committing, merging, or updating the daily runtime does not automatically require running the full suite locally.

- **Reuse valid results**: Verify covered code, build artifacts, and environment; reuse results from the current turn, subagents, or CI on the same commit when inputs have not changed. After fixes, re-run failed cases and adjacent paths first.
- **Expand when needed**: Follow the call chain if targeted tests expose cross-module issues. Run full `npm test` locally only when key risks cannot be covered selectively or when full verification is explicitly requested, noting the reason.
- **CI coverage** — [GitHub Actions](../.github/workflows/ci.yml) runs `npm test` on Ubuntu with Node.js 22 for pushes to `main` and pull requests. Changes limited to Markdown, `docs/` (including demo assets), or issue forms skip the run. The portable bundle ships `docs/portable.md` and `docs/zh-CN/portable.md` as its READMEs, so either guide triggers CI. Changes that also touch code still run CI. You can run the workflow manually at any time. Use CI for general regression, mark unfinished checks as pending and verify macOS-specific behavior and desktop UI locally.

### Targeted Test Commands

For permission changes use `npm run test:permissions` for the card protocol, `npm run test:permissions -- ui` for just the dialog, or `npm run test:permissions -- policy` for scope and provider rules. Narrow a group by test name, e.g. `npm run test:permissions -- card preflight`. The UI case reads source directly. Backend cases compile incrementally in `.test-dist/`, use temporary state and mock providers, then remove the fixtures. None rebuilds `dist/`. Check the packaged card separately when changing its build or size.

Run `npm ci --ignore-scripts` for initial setup, lockfile changes, or after compacting. When build artifacts already match current source, run only the `node --test` portion; build at most once per verification batch.

| Scenario | Run in Dev Directory |
| --- | --- |
| Docs only | Check affected links, anchors, commands, examples, and `git diff --check` (no `npm ci` needed) |
| Reads compiled `.test-dist/` modules only | `./node_modules/.bin/tsc && node --test test/result-view.test.mjs` |
| Reads bundled `dist/` server or pages only | `npm run build && node --test test/agy-replay.test.mjs` |
| Depends on both outputs | `./node_modules/.bin/tsc && node scripts/build.mjs && node --test --test-concurrency=1 test/inline.test.mjs test/viewer.test.mjs` |
| Verify existing runtime bundle | `npm run check:runtime` checks existing `dist/` only—does not test unbuilt source edits |

Filter a single test with e.g. `node --test --test-name-pattern="standalone iframe" test/agy-replay.test.mjs`; verify the executed test count is non-zero before reporting a pass.

**Match verification to risk.** Protocol changes cover legacy clients, omitted args, explicit overrides, and invalid combinations. State changes cover cancellation, reconnects, duplicate events, and process exits. Permission changes cover deny paths and prove no CLI was spawned. UI changes verify real interactions and sync, distinguishing simulated events, native runs, and visible desktop behavior.

**Compare performance against a baseline.** Hold inputs and environment constant and measure relevant metrics (launches, bytes read, response size, wait latency, idle processes, memory) with the feature off vs. on while verifying answer completeness. Distinguish character counts, model-reported tokens, cache hits, and actual billing. See [Early Verification History](verification-history.md) for historical numbers.

### Runtime Bundles & Live Smoke Tests

- `npm run portable -- ../ai-collab-runtime` builds a standalone runtime from source into a new directory without reusing old `dist/`. It includes only explicit scripts, templates, plugin manifests, runtime docs, and bundled outputs with third-party notices—never copying local config, observations, state, or test data. The `portable` test uses a temp home directory to verify the four client config snippets, disabling, and post-migration resumption; real host loading, login, and billing are verified separately.
- `scripts/build.mjs` bundles server, worker, exporter, viewer, and native drivers with on-demand typography assets, preserving `dist/THIRD_PARTY_NOTICES.txt` and linked legal comments. Run `npm run compact` only when pruning after verification—it moves `node_modules/` aside, runs `test/bundle.test.mjs`, removes `node_modules/` and `.test-dist/` on pass, or restores `node_modules/` on failure.
- Automated regressions use temp policies, mock CLIs, and isolated dirs. `npm run smoke` spends real model quota (one start + one follow-up per specified platform); confirm user authorization, platforms, exact model IDs, policy, and session capabilities first. Specify models via `AI_COLLAB_SMOKE_<UPPER_PROVIDER>_MODEL`. `--single-use` runs one turn and verifies resume rejection on supporting platforms.

Confirm `dist/` matches target source before live smoke runs (restoring dev deps and rebuilding if stale). Examples (independent—pick only what needs verification):

```sh
AI_COLLAB_SMOKE_CODEX_MODEL='<selected-model-id>' npm run smoke -- codex
AI_COLLAB_SMOKE_CLAUDE_MODEL='<selected-model-id>' npm run smoke -- claude
AI_COLLAB_SMOKE_CODEX_MODEL='<selected-model-id>' AI_COLLAB_SMOKE_CLAUDE_MODEL='<selected-model-id>' npm run smoke -- --single-use codex claude
```

### Updating the Daily Runtime

Perform only when replacing the active installation is authorized. For portable bundles, follow [Upgrade, Rollback, and Disable](portable.md#upgrade-rollback-and-disable). For source installs:

1. **Confirm version and path.** Verify which `dist/server.js` clients actually execute, the target commit, any uncommitted diffs, state/conversations paths, history scopes, and all clients sharing the install. Keep logins, external policies, and env vars intact.
2. **Prepare the switch.** Reuse verified artifacts matching target source or build in an isolated directory. Resolve pending messages and wait for active tasks to finish. Keep a restorable previous bundle and back up data before format or path changes.
3. **Swap and verify.** Replace runtime files as a complete set (never mix old and new chunks). Reload each MCP client, verify discovery per [Quick Start](../README.md#quick-start), inspect an existing `task_id` for history, and reopen UI pages—no new model call required.
4. **Rollback on failure.** Check the actual loaded path and first error. Restore the previous bundle if needed; if an older version cannot read new records, keep the new data intact and recover using the pre-upgrade backup in a separate directory.

## Adding a New Platform

1. Inspect the native CLI's version, protocol, and limits first. Register session, permission, and optional capabilities in `src/platforms.ts`, distinguishing verified evidence, untested config, and unintegrated features while preserving default behavior when optional flags are omitted.
2. Implement `invoke` and `parse` in `src/providers/` using `protocol.ts` and register the adapter in `index.ts`. Pass task materials via stdin so text is never interpreted as shell syntax. Distinguish process exit, tool errors, native turn completion, and session IDs.
3. Wire binary resolution, model config, effort discovery, permissions, and session controls by capability. Register control drivers only for supported operations. Report missing native equivalents clearly rather than silently widening permissions or retrying.
4. Update mock CLIs, temp policies, manifests, tests, examples, and [Tool Reference](reference.md) covering start, resume (or explicit rejection), errors, cancellation, long output, and policy denial. Platform observations are optional initiator notes, never an adapter prerequisite.
