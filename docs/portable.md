# AI Collab MCP Portable Runtime

**English** | [简体中文](zh-CN/portable.md)

Requires Node.js 22 or newer. Extract into a stable directory and keep the folder intact—no npm install is required. Install and sign in only to the recipient CLI(s) you plan to invoke; real runs use each CLI's own account and billing.

## Connecting

Run one of the following commands from the portable bundle root. The script only prints a config snippet with absolute paths to your current Node binary and server entry; it never reads or modifies client config files.

| Initiating client | Generate configuration | Where to merge |
| --- | --- | --- |
| Codex | `node scripts/client-config.mjs codex` | `mcp_servers.ai-collab` |
| Claude Code | `node scripts/client-config.mjs claude` | `mcpServers.ai-collab` |
| Antigravity | `node scripts/client-config.mjs antigravity` | `mcpServers.ai-collab` |
| DeepSeek Harness | `node scripts/client-config.mjs dsh` | Merge `servers.ai-collab` into `mcp-manager.config.servers` |

Merge only the `ai-collab` entry into your client config while preserving existing servers. Other stdio-compatible MCP hosts can launch `dist/server.js` directly with Node using a single absolute path argument. Plugin hosts must support `${PLUGIN_ROOT}` in `mcp.json`. If a desktop client cannot locate a recipient CLI on `PATH`, set `AI_COLLAB_CODEX_BIN`, `AI_COLLAB_CLAUDE_BIN`, `AI_COLLAB_AGY_BIN`, or `AI_COLLAB_DSH_BIN` to the CLI's absolute path in the server's `env`.

Antigravity's plugin loader selects either `mcp.json` or `mcp_config.json` depending on Agent Plugins compatibility mode; both point to the same server. If you already registered the server manually, do not add a duplicate. Antigravity App versions supporting `global` entrypoints expose public history under **Plugins → Collaboration history** in the left sidebar; the CLI does not render that page.

Reload the MCP server. Check for seven conversation tools. Use `get_collaboration_guidance`, `start_task`, `get_task`, `continue_task` and `cancel_task` for planning and task management, `control_session` for native operations and `show_collaboration` to attach a card. Hosts may also list internal tools for cards, history and file navigation. Models should not call those tools.

**Language.** Leave `AI_COLLAB_LOCALE` unset or use `auto` to follow the client, then the system. Cards and history can also read the language when they open. Hosts that share it only then may show a different sidebar label. Unsupported system languages fall back to Simplified Chinese. For a fixed language, run `node scripts/client-config.mjs codex en` with your client name and `en` or `zh-CN`, or set that value in the server environment. Reload MCP and reopen the view. Saved messages and tool output keep their original language.

## Login & Custom Gateways

The server preserves native login directories, system proxies, and CA certificates, filtering subprocess environment variables per platform. If a custom gateway requires additional variables, set `AI_COLLAB_CODEX_ENV_PASS`, `AI_COLLAB_CLAUDE_ENV_PASS`, `AI_COLLAB_AGY_ENV_PASS`, or `AI_COLLAB_DSH_ENV_PASS` in the MCP server's `env` as a comma-separated list of variable names (for example `MY_GATEWAY_KEY,MY_GATEWAY_URL`). Values come from the host's existing environment—never paste secrets into the allowlist or prompts. Reload the server for changes to take effect.

When DSH receives tasks, use `deepseek-official/deepseek-flash` for read-only, resumable sessions. Keep `dist/dsh-readonly.yml`. Save credentials in DSH Models or set `DEEPSEEK_API_KEY` in the MCP server environment.

## Model Authorization and Verification

On first install, create `~/.config/ai-collab-mcp/model-policy.json` using `examples/model-policy.json` as a template. Set `enabled` to `true` and allow only the models you choose. Keep any existing policy. Example IDs do not indicate local availability. The server rejects new tasks if the policy is missing.

Call `get_collaboration_guidance` with `{"topic":"targets"}` to check connectivity and local authorization. This does not start a model or verify a remote login. Neither clients nor scripts change the policy for you.

## Records & Permissions

- Portable bundles share `~/.local/state/ai-collab-mcp` by default across versions. Raw records live in per-task directories and readable Markdown copies live in its `conversations` subdirectory. These directories may contain prompts, file paths, and tool output—copy the entire state directory when backing up, and never redistribute it with the bundle.
- To customize locations, set `AI_COLLAB_STATE_DIR` and `AI_COLLAB_CONVERSATIONS_DIR`. When migrating from a source install while keeping history, point them explicitly at the original `.state` and `conversations` directories. Keep absolute paths identical across all clients, user interaction sessions, and export scripts. Portable bundles ship without personal observations; add your own files under `guidance/` if needed.
- `clean` reduces native customizations per platform, though `agy` may still load rules and hooks. Common credential patterns are redacted in errors and tool details, while normal Q&A and context remain verbatim. Inspect logs and screenshots before sharing bug reports.
- New collaborations enable integrated web tools by default; `web: false` disables them for the current turn only and continuations restore session defaults. On `agy`, this controls URL reading only and cannot guarantee standalone search is disabled.
- Without view defaults, tasks run in the background. MCP Apps clients can set `default` or per-provider entries to `"inline"` in `view-defaults.json`. Per-call `view` overrides defaults; `view: true` opens the local read-only web viewer. Run `node dist/viewer.js --interact <task-id>` from the bundle root to open the user-only interaction page (do not share its URL). `read-only` restricts writes, not file reads. Private turns remain in native CLI history. Closing a page never cancels a submitted task.
- New resumable Codex tasks with `context_mode: "native"` use Codex App Server and attempt to place the thread into a desktop sidebar group; grouping failures do not affect task execution, and existing `exec` sessions continue using `exec`. Pass `initiator_model` when the initiating model is known. Native context may load extra tools and hooks; the default `clean` mode stays on `exec`.
- Live cards accept interjections by default on eligible turns. Use `allow_input: false` with `show_collaboration` for a read-only card. Use [sidebar history](reference.md#collaboration-history) to archive or restore conversations and manage the MCP trash. History cannot send messages.
- Use **Projects** in history to group loaded conversations, and **···** to copy IDs or paths. On Antigravity hosts with `aux_pane`, select a conversation in **Collaboration panel** and choose **Connect live**. Interjections go to the selected recipient only.
- Writable cards and the user interaction composer hold sends for 5 seconds so you can undo or click **Send now**. When a public Codex App Server turn shows mid-turn steering, submissions apply to the active turn under its current permissions and may increase reasoning usage; unconfirmed deliveries never auto-retry—verify native history first.
- In Codex Desktop versions supporting global entrypoints, look for **Collaboration history** under sidebar apps. It shares the Antigravity App history controls. When both servers share the same state directory, conversations directory, and history scope, public collaborations from either direction are visible. Refresh manually, or open older records by full task ID. The native Codex sidebar group shows only qualifying Codex threads.
- Cards format Markdown and complete equations as text arrives. Reopen earlier answers to see the formatting. Click a file reference to view or copy its location. Editor launch is off by default. Code and unparsed math retain their original text.
- Open **Collaboration history → Settings → Model defaults** before starting a collaboration. Select an enabled platform and model, then save web and Shell defaults for new collaborations and a duration for future card edits. Existing permissions and approval checks stay in place.
- Open the gear in the card header or history sidebar for **Display**. Colors and text size follow the client by default, with grayscale and 14 px as fallbacks. Motion follows the system. You can expand regular prompts by default. Private content stays hidden. The client saves these preferences when it allows `localStorage`.
- Click **Resume** when a card displays an idle pause state. After restarting the MCP server, reattach with `show_collaboration` using the existing `task_id`—no need to restart the task.
- New sessions on supported connections default to [manual review](reference.md#native-approval-modes). Use `view: "inline"` to handle live prompts. Existing sessions retain their mode. Native Auto requires confirmation.
- Before asking the recipient to reply from an inline card, expand **Next turn permissions** to inspect or [change permissions](reference.md#permission-changes-and-live-approval). Confirm increases inside the live card. If the client cannot isolate card data, use the optional macOS dialog by setting `AI_COLLAB_APPROVAL=system` in the MCP server environment. Closing a card does not cancel a queued message, whereas restarting MCP drops undelivered queues. Unsent silent card notices can still be withdrawn before the next public turn.

## Optional Limits & Conversation Cleanup

- After upgrading all processes sharing the policy file, you may add `"limits":{"providers":{"antigravity":{"workspace_write":false,"shell":false}}}` to version 1 `model-policy.json` to keep allowed models read-only. Limits can also be set under `limits.global` or `limits.models.<provider>.<model>`. Any `false` takes precedence and cannot be overridden with `true`. Disabling `shell` blocks Codex runs because Codex's built-in shell cannot be disabled individually by this bridge. `web_tools` governs bridged web tools and `native_context` governs `context_mode: "native"`.
- Local history is shared by default. Set `AI_COLLAB_HISTORY_SCOPE=lab-a` in a host's MCP env and reload to isolate state and readable copies without moving existing data; unset it to return. Scopes track concurrency independently but do not isolate OS accounts or native CLI histories.
- With matching directory and scope env vars, preview cleanup with `node scripts/history.mjs <root-task-id>`. After verifying paths and turn counts, add `--archive <confirmation>` to move the thread into local archive directories, or `--delete <confirmation>` after backing up to delete permanently. Cleanup covers the entire thread (including private turns) and requires active tasks, queues, pending notices, and takeovers to be cleared first. Native CLI history, external copies, and request deduplication indexes are unaffected.

## Upgrade, Rollback, and Disable

1. Stop starting new tasks, withdraw queued messages, and release any active takeovers. Wait for running tasks to finish or call `cancel_task`. Stop user interaction processes, disconnect all old MCP servers sharing the state directory, and close viewer pages (the viewer process exits ~90 seconds after the last disconnect).
2. Back up the full state directory and any custom conversations directory. Extract the new bundle into a fresh directory while keeping the old one. Regenerate client config snippets and update only the server path while keeping your existing `env`. Reload each client, verify tools and policy, and fetch a historical turn with `get_task`. Never run old and new versions simultaneously against the same state directory.
3. To roll back, stop the new version and keep a snapshot of its data. If the older version cannot read a newer record format, restore your pre-upgrade backup to a separate directory and point the older version there so you do not overwrite newer records. Native provider-side session changes cannot be undone via local backups.
4. To pause model invocations without removing the server, set `enabled: false` in `model-policy.json` (in-flight workers stop while history queries keep working). To disable completely, complete Step 1, remove the `ai-collab` entry from each client config, and reload. Program files, policy files, and history can be kept or deleted independently; for source installs storing data inside the repo, back up data before moving or removing the directory.

## License

Copyright 2026 Luxuan Sun

Licensed under the Apache License 2.0. See `LICENSE` and `NOTICE` in the bundle root, and `dist/THIRD_PARTY_NOTICES.txt` for bundled third-party licenses.
