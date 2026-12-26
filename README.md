# AI Collab MCP

**English** | [简体中文](README.zh-CN.md)

A local Model Context Protocol (MCP) server for multi-AI collaboration, independent code reviews, second opinions, and resumable native CLI sessions across **Codex**, **Claude Code**, and **Antigravity (`agy`)**.

Start tasks from any compatible MCP client (Codex, Claude Code, Antigravity, or any stdio MCP host) using your existing CLI logins and billing—without duplicating API keys, leaking parent chat history, or giving up explicit model and permission controls.

Currently in Beta. See the [Changelog](CHANGELOG.md) and [Upgrade Notes](CHANGELOG.md#upgrade-notes).

## Why AI Collab MCP

- **Reuse existing CLI logins**: Invokes official native CLIs (`codex`, `claude`, `agy`) under your local account and billing—no separate API keys required.
- **Explicit multi-AI collaboration**: Delegate a task, get an independent second opinion, or resume multi-turn native CLI sessions with explicit `continue_task` calls and adjustable `effort`.
- **Native UI & MCP Apps**: Watch live progress, tool calls, Markdown, and LaTeX math inside MCP Apps inline conversation cards, browse shared history in the Codex / Antigravity sidebar **Collaboration Replay**, or use the local read-only web viewer and macOS Antigravity terminal viewer.
- **Bounded permissions & user control**: External user-managed `model-policy.json` allowlist and capability limits, read-only default, per-turn web/shell controls, 5-second send undo window, live Codex App Server mid-turn corrections, and a dedicated user-only takeover interface (`npm run interact`).

## Quick Start

Requires Node.js 22+. Install and sign in only to the recipient CLI(s) you plan to call; real executions use each CLI's own account and billing.

If you have a standalone portable bundle, follow the [Portable Runtime Guide](docs/portable.md) to connect, upgrade, or disable without installing npm dependencies. To run from source:

1. **Build the runtime bundle.** Run in the repository root after cloning or pulling updates:

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

2. **Connect your MCP client.** Run `node scripts/client-config.mjs codex` (or replace `codex` with `claude` or `antigravity`). The script prints a config snippet using your current installation path—merge only the `ai-collab` entry into your client config. Other hosts can launch `node /absolute/path/to/dist/server.js` over stdio.
3. **Configure the model allowlist (user-managed).** Copy [examples/model-policy.json](examples/model-policy.json) to `~/.config/ai-collab-mcp/model-policy.json`. Both the top-level `enabled` switch and each target model entry must be `true`. Missing, invalid, or unlisted models are rejected. AI agents are not allowed to edit or bypass this file.
4. **Verify discovery.** Confirm your client discovers the seven conversation tools below, then call `get_collaboration_guidance` with `{"topic":"targets"}` to verify your allowed models. This check does not start a model or verify remote account login.

To build a standalone distributable bundle, run `npm run portable -- ../ai-collab-runtime` (the target directory must not already exist). It leaves your source `dist/` untouched. Because source installs and portable bundles use different default state directories, see [Upgrade, Rollback, and Disable](docs/portable.md#upgrade-rollback-and-disable) before switching.

`npm start` launches the same stdio server manually (waiting for MCP protocol input is expected); normally your MCP host spawns it. See [Connecting Clients](docs/reference.md#connecting-clients) and [Model Allowlist](docs/reference.md#model-allowlist) for details.

Native login directories, system proxies, and CA certificates are preserved, and auth variables are filtered per recipient platform. If you use a custom gateway requiring extra environment variables, see [CLI Environment and Diagnostics](docs/reference.md#cli-environment-and-diagnostics). Avoid pasting credentials into prompts or context—normal Q&A is saved verbatim.

Optional features include [User Permission Limits](docs/reference.md#user-permission-limits) and [History Scopes & Per-Conversation Cleanup](docs/reference.md#history-scopes-and-per-conversation-cleanup). By default, existing policy and shared history paths are used. Preview cleanup locally with `npm run history -- <conversation-id>` before confirming archive or deletion.

## Running a Collaboration

Reuse the recipient platform and model the user explicitly chose in the current chat; ask if unclear. Pass only the task and necessary materials—parent chat history is never forwarded automatically. `read-only` (the default) restricts file writes, not file reads. Before an independent review, check [Information Boundaries](docs/collaboration-workflow.md) and [Context and Permissions](docs/reference.md#context-and-permissions).

| Goal | Tool | Notes |
| --- | --- | --- |
| Check capabilities | `get_collaboration_guidance` | Query allowed targets, effort levels, permissions, or view defaults on demand |
| Start a turn | `start_task` | Pass `provider`, `model`, `cwd`, `prompt`. Set `wait_until_done: true` to wait once for the reply |
| Retrieve results | `get_task` | Passing `task_id` alone waits until stopped. Short replies return in full; long replies return a section index first |
| Follow up | `continue_task` | Explicitly run the next turn on the same native session and model; optionally change `effort` for this and later turns |
| Inline card | `show_collaboration` | Attach an MCP Apps inline card to a `task_id` in supported clients; add `allow_input: true` when user interjections are requested |
| Stop work | `cancel_task` | Closing a view or disconnecting does not cancel a running task |
| Native control | `control_session` | Run supported native session operations such as manual compaction |

New collaborations enable each recipient platform's integrated web tools by default without requiring the model to use them. `web: false` and `web: true` apply to the current turn only and restore session defaults on the next turn. For persistent tool restrictions, pass an explicit `capabilities` array. On Antigravity (`agy`), the web switch controls URL reading (`read_url`) and has no verified toggle for standalone web search. Shell access is configured separately.

Example prompt when asking **Codex** for a review from **Antigravity** (see [Starting a Codex Collaboration from Antigravity](docs/reference.md#starting-a-codex-collaboration-from-antigravity); replace `<model>` with an allowed model ID):

> Use Codex with `<model>` to do a read-only review of the changes in this project and show the collaboration card inline. Summarize the issues and suggested fixes when done.

## Viewing Collaborations

Omitting `view` uses your [display defaults](docs/reference.md#choosing-a-display-mode) (background execution when unset). The initiating model waits once with `get_task` to retrieve the answer.

| Need | Entry Point |
| --- | --- |
| Watch live progress, tool traces, and history inline in chat | Select `view: "inline"` in an MCP Apps client, then call [`show_collaboration`](docs/reference.md#inline-collaboration-cards) with `task_id`. Use the top-right palette to switch themes or enable "Expand prompts by default". |
| Browse collaborations across platforms in Codex or Antigravity | Open [Sidebar Collaboration Replay](docs/reference.md#sidebar-collaboration-replay) under **More** in Codex Desktop or **Plugins** in Antigravity App. Pick a recent session or enter a full ID, with manual refresh. |
| Keep a native thread in the Codex Desktop sidebar | When native context is permitted, start a resumable Codex task with `context_mode: "native"`. [Codex App Server](docs/reference.md#codex-native-collaboration) titles the thread and attempts to place it in the Collaboration group; works alongside inline cards. |
| Open a local read-only web page | Use `view: true` to reuse the shared dashboard, or pass [`view: "conversation"`](docs/reference.md#single-page-viewer) to `get_task` for a single-thread read-only link. |
| Watch Antigravity in Terminal.app | Antigravity tasks on macOS support `view: "native"` (controls display only). |

Both inline cards and sidebar replay render Markdown and LaTeX math locally once a turn completes; historical records can be reopened directly.

Tasks and replies are stored locally. Materials sent to a recipient still pass through the selected CLI and its backing service.

## User Intervention

**Card interjections**: Pass `allow_input: true` when attaching a card, then pick **To** and **Reply** separately. Messages wait 5 seconds before sending so you can undo (Esc) or click **Send now**. When a public Codex App Server turn shows mid-turn steering, you can correct an active turn in place; otherwise, messages queue and re-verify permissions before launching the next turn. See [Card Interjections and Undo](docs/reference.md#card-interjections-and-undo).

**Direct private turns or takeover**: Run `npm run interact -- <task-id>` manually from the project directory (replacing `<task-id>` with a real task ID). Open the user-only local URL printed in the terminal for targeted follow-ups, public notices, private turns, takeover, or [session controls](docs/reference.md#sessions-and-independent-requests). Regular read-only links cannot write. Private turns stay hidden in inline cards and sidebar replay while remaining in native CLI history. See [User Interaction Entry](docs/reference.md#user-interaction-entry).

## Documentation

- [Report a Bug or Feature Request](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) · [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)
- [Tool Reference & Examples](docs/reference.md#initiator-preparation-and-task-management) · [Sessions & Usage](docs/reference.md#sessions-history-and-usage) · [Display & Records](docs/reference.md#viewing-conversations-and-records) · [State & Recovery](docs/reference.md#state-concurrency-and-recovery)
- [Maintainer Conventions](AGENTS.md) · [Development & Testing Guide](docs/development.md) · [Git Workflow](docs/development.md#git-workflow)
- [Interactive Collaboration Plan](docs/interactive-collaboration-plan.md) tracks phase status, native capabilities, and verification results.

## License

Copyright 2026 Luxuan Sun

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright attribution and `dist/THIRD_PARTY_NOTICES.txt` for bundled third-party licenses.
