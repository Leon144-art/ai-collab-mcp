# AI Collab MCP

**English** | [简体中文](README.zh-CN.md)

AI Collab MCP connects [Codex](docs/reference.md#codex), [Claude Code](docs/reference.md#claude-code), [Antigravity (`agy`)](docs/reference.md#antigravity) and [DeepSeek Harness (`dsh`)](docs/reference.md#deepseek-harness) through a local Model Context Protocol server.

Use any compatible MCP client to delegate a task, get a second opinion, or continue a native CLI session. You choose the recipient, model, roles and permissions. The bridge sends the task and selected context. A resumed session can also use its own history.

**Beta · 0.4.1 in development** · [Changelog](CHANGELOG.md) · [Upgrade notes](CHANGELOG.md#upgrade-notes)

<p align="center">
  <img src="docs/assets/inline-review.en.gif" width="690" alt="In a sample code review, Gemini spots a coupon threshold bug. Expanding Tools shows the comparison in coupons.ts.">
  <br>
  <em>Sample review · Open Tools in the <a href="docs/reference.md#inline-collaboration-cards">inline card</a> to check the code behind a suggestion.</em>
</p>

## Why AI Collab MCP

- **CLI credentials.** Register the server in your [initiating client](docs/reference.md#connecting-clients) and choose a [recipient](docs/reference.md#recipient-platforms) for each task. Each recipient uses its local CLI credentials and billing.
- **Session control.** Use `continue_task` for follow-ups and adjust `effort` where supported. You can also [attach an existing session](docs/reference.md#attach-an-existing-session) after confirmation.
- **Conversation views.** Follow progress and tool calls in an inline card, open **Collaboration history** in Codex or Antigravity, or use the local read-only web viewer. On macOS you can also watch Antigravity in Terminal.
- **User controls.** Set model and tool limits in `model-policy.json`. Workspace access defaults to read-only. Undo a send within five seconds, steer an active public Codex App Server turn, or take over with `npm run interact`.

## Quick Start

Requires Node.js 22+. Install and sign in only to the recipient CLI(s) you plan to call; real executions use each CLI's own account and billing.

If you have a standalone portable bundle, follow the [Portable Runtime Guide](docs/portable.md) to connect, upgrade, or disable without installing npm dependencies. To run from source:

1. **Build the runtime bundle.** Run in the repository root after cloning or pulling updates:

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

2. **Connect your initiating client.** Choose the command for your host in the [setup table](docs/reference.md#connecting-clients), for example `node scripts/client-config.mjs codex`. Merge only the `ai-collab` entry. Other compatible hosts can launch `node /absolute/path/to/dist/server.js` over stdio.
3. **Configure the model allowlist (user-managed).** On first install, create `~/.config/ai-collab-mcp/model-policy.json` using [examples/model-policy.json](examples/model-policy.json) as a template. Both the top-level `enabled` switch and each target model entry must be `true`. Missing, invalid, or unlisted models are rejected. AI agents are not allowed to edit or bypass this file.
4. **Verify discovery.** Confirm your client discovers the seven conversation tools below, then call `get_collaboration_guidance` with `{"topic":"targets"}` to verify your allowed models. This check does not start a model or verify remote account login.

To build a standalone distributable bundle, run `npm run portable -- ../ai-collab-runtime` (the target directory must not already exist). It leaves your source `dist/` untouched. Because source installs and portable bundles use different default state directories, see [Upgrade, Rollback, and Disable](docs/portable.md#upgrade-rollback-and-disable) before switching.

`npm start` launches the same stdio server manually (waiting for MCP protocol input is expected); normally your MCP host spawns it. See [Connecting Clients](docs/reference.md#connecting-clients) and [Model Allowlist](docs/reference.md#model-allowlist) for details.

Native login directories, system proxies, and CA certificates are preserved, and auth variables are filtered per recipient platform. If you use a custom gateway requiring extra environment variables, see [CLI Environment and Diagnostics](docs/reference.md#cli-environment-and-diagnostics). Avoid pasting credentials into prompts or context—normal Q&A is saved verbatim.

Optional features include [User Permission Limits](docs/reference.md#user-permission-limits) and [History Scopes & Per-Conversation Cleanup](docs/reference.md#history-scopes-and-per-conversation-cleanup). By default, existing policy and shared history paths are used. Preview cleanup locally with `npm run history -- <conversation-id>` before confirming archive or deletion.

**Interface language.** By default, the plugin follows the client's interface language when available, then the system locale. To pin a language, set `AI_COLLAB_LOCALE=en` or `AI_COLLAB_LOCALE=zh-CN` on the existing MCP server. Reload the server and reopen the view. See [Interface language](docs/reference.md#interface-language) for client support and fallbacks.

## Running a Collaboration

Reuse the recipient platform and model the user explicitly chose in the current chat; ask if unclear. Pass only the task and necessary materials—parent chat history is never forwarded automatically. The default `read-only` mode limits writes. It cannot confine reads to the files you name. Before an independent review, check [Information Boundaries](docs/collaboration-workflow.md) and [Context and Permissions](docs/reference.md#context-and-permissions).

| Goal | Tool | Notes |
| --- | --- | --- |
| Check capabilities | [`get_collaboration_guidance`](docs/reference.md#get_collaboration_guidance) | Query allowed targets, effort levels, permissions, or view defaults on demand |
| Start a turn | [`start_task`](docs/reference.md#start_task) | Pass `provider`, `model`, `cwd`, `prompt`. Set `wait_until_done: true` to wait once for the reply |
| Retrieve results | [`get_task`](docs/reference.md#get_task) | Passing `task_id` alone waits for the task to finish. Short replies return in full; long replies return a section index first |
| Follow up | [`continue_task`](docs/reference.md#continue_task) | Explicitly run the next turn on the same native session and model; optionally change `effort` for this and later turns |
| Stop work | [`cancel_task`](docs/reference.md#cancel_task) | Closing a view or disconnecting does not cancel a running task |
| Native control | [`control_session`](docs/reference.md#control_session) | Check the recipient's supported operations before requesting one, such as manual compaction |
| Inline card | [`show_collaboration`](docs/reference.md#show_collaboration) | Attach a live card with `task_id` in an MCP Apps client. To make this card read-only, set `allow_input: false` |

To check whether work is running, use [`get_task`](docs/reference.md#get_task) with `{"status":"active","count_only":true}`. For a single ID, filter by title or model and request `fields:["task_id"]`.

**New sessions default to manual review** (`review`) on supported connections. Antigravity uses ACP, Claude Code uses interactive tool prompts and Codex uses review on App Server. In a trusted client, open the live card with `view: "inline"` to handle requests. Unanswered card requests expire after 90 seconds. Existing sessions keep their approval mode and connection.

On a live card, changes to **Next turn permissions** save automatically. They take priority when either you or the initiating AI continues the conversation. Use **Undo** before the next turn starts. Native `auto` requires confirmation. Antigravity ACP can combine Auto, Shell and web access. Codex App Server and Antigravity Auto with Shell can start read-only, but their reviewers may grant extra writes and network access. See [approval modes and per-provider defaults](docs/reference.md#native-approval-modes).

Before your first collaboration, open **Collaboration history → ⚙ Settings → Model defaults**. Pick a platform and model, choose web and Shell defaults for new collaborations, and set the duration for future card edits. Click **Save**. Interactive cards open these settings for their own model. [Tool defaults and limits](docs/reference.md#context-and-permissions)

Example prompt when asking **Codex** for a review from **Antigravity** (see [Starting a Codex Collaboration from Antigravity](docs/reference.md#starting-a-codex-collaboration-from-antigravity); replace `<model>` with an allowed model ID):

> Use Codex with `<model>` to do a read-only review of the changes in this project and show the collaboration card inline. Summarize the issues and suggested fixes when done.

## Viewing Collaborations

Omitting `view` uses your [display defaults](docs/reference.md#choosing-a-display-mode) (background execution when unset). The initiating model waits once with `get_task` to retrieve the answer.

| Need | Entry Point |
| --- | --- |
| Watch live progress, tool traces, and history inline in chat | Select `view: "inline"` in an MCP Apps client, then call [`show_collaboration`](docs/reference.md#inline-collaboration-cards) with `task_id`. Use the gear in the card header or history sidebar to adjust colors, prompt expansion, text size, reply folding and motion. |
| Browse collaborations across platforms in Codex or Antigravity | Open [Collaboration history](docs/reference.md#collaboration-history) under **More** in Codex Desktop or **Plugins** in Antigravity App. Pick a recent session or enter a full ID, with manual refresh. |
| Follow one collaboration beside your chat in Antigravity | In clients with a side pane entry, open [Collaboration panel](docs/antigravity-replay.md), select a public conversation and click **Connect live**. |
| Keep a native thread in the Codex Desktop sidebar | When native context is permitted, start a resumable Codex task with `context_mode: "native"`. [Codex App Server](docs/reference.md#codex-native-collaboration) titles the thread and attempts to place it in the native collaboration group; works alongside inline cards. |
| Open a local read-only web page | Use `view: true` to reuse the shared dashboard, or pass [`view: "conversation"`](docs/reference.md#single-page-viewer) to `get_task` for a single-thread read-only link. |
| Watch Antigravity in Terminal.app | Antigravity tasks on macOS support `view: "native"` (controls display only). |

Cards format Markdown and complete LaTeX expressions as text arrives. In cards and replay, click a [file reference](docs/reference.md#file-references) such as `Icon.cpp:324` to inspect or copy the location. Reopen older answers to see the same formatting.

Tasks and replies are stored locally. Materials sent to a recipient still pass through the selected CLI and its backing service.

In [Collaboration history](docs/reference.md#collaboration-history), open **Projects** to group conversations by workspace or drag them into your own projects. Use **···** to rename, favorite, copy an ID or path, archive, or move a conversation to the MCP trash. Both archiving and moving to trash are reversible. Only permanent deletion frees space. Native CLI sessions are unaffected. [Watch a conversation move to Trash and back](docs/reference.md#organize-local-history).

## User Intervention

**Stop a turn.** Click **Stop turn** at the top right of a live, interactive card. Completed actions remain in effect. If you send to **Both** and ask the recipient to reply, the initiator gets context for a later exchange. It won’t wake up to supervise or stop the turn.

**Keep syncing.** Drag the top-right switch toward the lock or click the countdown. Drag back to pause after 35 idle seconds. The arrow refreshes or resumes the card. Recognized side panels stay connected by default. [Card behavior](docs/reference.md#inline-collaboration-cards)

**Card interjections.** Live cards accept input by default on eligible turns. Sidebar history has no message composer. Choose **To** and **Reply** separately. Messages wait 5 seconds before sending so you can undo (Esc) or click **Send now**. When a public Codex App Server turn shows mid-turn steering, you can correct the active turn in place. A queued follow-up starts only after the current turn succeeds and permissions are rechecked. See [Card Interjections and Undo](docs/reference.md#card-interjections-and-undo).

**Direct private turns or takeover**: Run `npm run interact -- <task-id>` manually from the project directory (replacing `<task-id>` with a real task ID). Open the user-only local URL printed in the terminal for targeted follow-ups, public notices, private turns, takeover, or [session controls](docs/reference.md#sessions-and-independent-requests). Regular read-only links cannot write. Private turns stay hidden in inline cards and sidebar replay while remaining in native CLI history. See [User Interaction Entry](docs/reference.md#user-interaction-entry).

## Documentation

[Client setup](docs/reference.md#connecting-clients) · [Recipients](docs/reference.md#recipient-platforms) · [Conversation tools](docs/reference.md#conversation-tools) · [Sessions and usage](docs/reference.md#sessions-history-and-usage) · [Views and records](docs/reference.md#viewing-conversations-and-records) · [State and recovery](docs/reference.md#state-concurrency-and-recovery)

- [Report a Bug or Feature Request](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) · [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)
- [Maintainer Conventions](AGENTS.md) · [Development & Testing Guide](docs/development.md) · [Git Workflow](docs/development.md#git-workflow)
- [Interactive Collaboration Plan](docs/interactive-collaboration-plan.md) tracks phase status, native capabilities, and verification results.

## License

Copyright 2026 Luxuan Sun

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright attribution and `dist/THIRD_PARTY_NOTICES.txt` for bundled third-party licenses.
