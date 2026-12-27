# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

## Unreleased

**Target version 0.4.2 · Beta**

This version has not been published. The plugin, MCP server, collaboration and replay cards, Codex integration and portable bundle all report the version from `package.json`. See the [versioning rules](docs/development.md#versioning).

### Collaboration & Sessions

- `get_task` can count active workers, filter recent conversations by provider, model, title and status, and return selected metadata fields. Missing indexes produce an incomplete result without scanning history.

- Live cards automatically save next-turn permission changes. The next public continuation uses them even when initiated by an AI. Undo is available until launch. Increasing access still requires confirmation.
- Live cards and initiating models can request [permission changes](docs/reference.md#permission-changes-and-live-approval). Confirm increases inside the live card. Unanswered requests expire after 90 seconds. The macOS dialog is opt-in. Antigravity supports per-turn file and directory requests.
- New sessions default to manual review on Antigravity ACP, Claude Code and Codex App Server when live approvals are supported. Explicit requests and per-provider `approval_defaults` take precedence. To keep the earlier behavior for a provider, [set its default to `deny`](docs/reference.md#native-approval-modes). Reload the MCP and open a fresh card. Existing sessions keep their settings and connection. No migration is required.
- Native Auto remains opt-in. Antigravity ACP can combine Shell and web access and forwards supported one-time command requests to the card. Codex App Server accepts Auto with a read-only starting sandbox. Both reviewers may allow additional writes and network access. Claude Code keeps its sandbox and domain rules. DSH stays read-only.
- The live card separates workspace access, approvals, tool switches and duration. Expand unavailable approvals for details. History omits the live next-turn editor.
- Review high-impact permission changes in one dialog, including the recipient, duration and applicable file, command and network risks. The card shows native Codex auto-review events when available.
- Show missing paths, directory reads and permission denials separately in tool details. Pass approved paths to Antigravity and ask for a precise filename when shell discovery is unavailable.
- Add [DeepSeek Harness](docs/reference.md#deepseek-harness) as an initiator and a read-only recipient, with session resumption and last-step usage.
- [Attach an existing Codex, Antigravity or DSH session](docs/reference.md#attach-an-existing-session) after confirmation. The first reply stays private until the CLI confirms the session ID. An unconfirmed attempt can be retried after it stops.
- Support initiating collaborations, resuming sessions, and retrieving answers through native **Codex**, **Claude Code**, and **Antigravity (`agy`)** CLIs. Long replies return a section index first for selective retrieval.
- Allow `continue_task` to adjust `effort` within the same native session. Subsequent turns inherit the new level; omitting `effort` adds no extra lookup overhead.
- Use [Codex App Server](docs/reference.md#codex-native-collaboration) when starting new resumable Codex sessions with `context_mode: "native"`, titling the thread and attempting to organize it into a desktop sidebar group. The default `clean` mode, `single-use` tasks, and existing `exec` sessions remain unchanged.
- Support `initiator_model` to identify the initiating model. Recipients receive clear source framing distinguishing initiating AI, direct user entry, and card input; card interjections allow selecting recipients and responder independently or syncing context silently.

### Interjections & Undo

- Stop the active public turn from the top right of a live card. Sending to **Both** now explains who will answer and when the other side receives context. Reload the updated MCP and open a fresh card. Existing conversations need no migration.
- [Live cards](docs/reference.md#show_collaboration) now allow interjections by default on eligible turns. Pass `allow_input: false` to keep a card read-only. Sidebar history has no message composer.
- Add a 5-second undo window before sending in [writable cards](docs/reference.md#card-interjections-and-undo) and the [user interaction entry](docs/reference.md#user-interaction-entry), with **Send now** to skip waiting and `Esc` to cancel while preserving the draft.
- Support live mid-turn corrections on active public Codex App Server turns. In-turn interjections share the current turn's answer and may increase reasoning usage; unconfirmed deliveries never auto-retry or silently convert into a next turn.
- Add next-turn permission previews, queued message withdrawal, and withdrawal of unsent silent card notices. Runtime details distinguish requested model, invoked model, and CLI-reported model.

### Viewing & Replay

- Permission and routing menus follow the card theme and close on a second click, outside click or Escape. Row highlights leave space around icons and arrows.
- The live card's top-right switch shows the 35-second idle countdown. Drag or tap to keep syncing. The circular arrow refreshes or resumes. Recognized side panels stay synced by default.
- **Collaboration history → Settings → Model defaults** lets you select a platform and model before you start a conversation. Interactive cards edit the same preferences for their current model. Save web and optional Shell defaults for new collaborations and preselect the duration of future card edits. Existing permissions and approval checks stay in place. Reload the updated MCP and reopen history to see the new tab.
- Live cards show inherited permissions until you make a change, then show its duration and which settings will revert. Extra read paths always expire after one turn. Extra reads and Shell domains now have space below their headings.
- A drag preview follows the pointer and the destination stays highlighted until the move is saved. Drag near a list edge to scroll or press Escape to cancel. Tab changes, project folders and tool details now transition more smoothly. The side pane keeps the read-only view visible until the first live update arrives.
- **0.4.0** adds [Projects](docs/reference.md#collaboration-history), which groups loaded conversations by workspace. Drag or use the menu to move them. Search, favorites, local titles and copyable IDs and paths are available in history. Switching tabs slides the underline unless motion is reduced. A divider separates delivery hints from the live message field.
- Hosts advertising Antigravity’s `aux_pane` can offer a separate [Collaboration panel](docs/antigravity-replay.md). Choose a conversation, then connect live on demand. The global reader stays read-only for messages. Reload the server and reopen the view. No history migration or new permissions are required.
- New collaborations can use a per-request initiator model hint when no explicit name was supplied. Existing sessions keep their recorded label. Unknown models still display as “Initiator”.

- **0.3.1** adds **Recent**, **Archived** and **Trash** to the sidebar. Archive and unarchive without moving the conversation. Moving to the MCP trash, permanently deleting one conversation or emptying Trash shows a confirmation with turn counts, private turns and estimated space. Restore to Recent at any time before permanent deletion. There is no automatic purge. Native sessions are unchanged.

- The [interface language](docs/reference.md#interface-language) now follows the client by default, falling back to the system locale. Set `AI_COLLAB_LOCALE` to `en` or `zh-CN` to override it, or use `auto` to resume automatic selection. No extra requests or model calls are needed.
- Separate client setup, four recipient platforms, seven conversation tools and app-only controls in both guides. Complete the model, permission and usage tables and align the examples and interface labels.

- Add [inline MCP Apps collaboration cards](docs/reference.md#inline-collaboration-cards) with history paging, per-turn inspection (request details, tools, file activity, usage, runtime), Markdown and complete formulas rendered as text arrives, and plain-text progress and error messages. Expanding long answers re-renders accumulated text and disables clickable external links until full text loads.
- **0.3.2** Cards and history now follow client colors by default, falling back to grayscale when necessary. Support dark themes with translucent text or modern CSS colors. Keep manual palette choices.
- Long replies keep streaming past 8,192 characters. Choose a folding threshold or **Never** independently of prompt expansion. The percentage tracks the visible share of the reply so far.
- Open the gear in the card header or history sidebar to set colors, prompt expansion, text size, reply folding and reduced motion. Text size follows the client and motion follows the system by default. Private content stays hidden.
- Keep the history list stable when opening conversations. Preserve the ID field and drafts across Recent, Archived and Trash. Rapid switches show the last selection.

- Show a **Resume** control when an inline card pauses after idle timeout, and allow reattaching an existing `task_id` without resending tasks.
- Share [Collaboration history](docs/reference.md#collaboration-history) across Codex Desktop and Antigravity App to read public collaborations from the same history scope regardless of initiator, with session selection, full ID lookup, manual refresh, and zero idle polling. Entry placement and pinning depend on the client.
- Show compact [file references](docs/reference.md#file-references) in cards, replay and the standalone viewer. Click to inspect or copy a location. Local VS Code navigation is optional and off by default.
- Render LaTeX math natively with bundled Temml and a Latin Modern Math font subset in inline cards and sidebar replay (scaling with body font size). Historical answers render on reopen without migration; code blocks stay verbatim and unparseable math falls back to source text.

### Permissions & Privacy

- Support user-configured policy `limits` restricting workspace writes, native context, web tools, and shell execution, verified before launch and during execution.
- Separate per-turn `web` overrides from persistent session `capabilities` defaults; continuations restore session settings under the active user policy.
- Filter subprocess environment variables per recipient platform and redact common credentials from diagnostics. Personal collaboration observations stay local only.
- Add standalone portable runtime bundles, local conversation archiving/deletion, and isolated history scopes per project or client.
- The portable bundle includes both `README.md` and `README.zh-CN.md`. The language links work offline.

### Upgrade Notes

**Upgrading to 0.4.2.** Reload the updated MCP server in each client and reopen Collaboration history and live cards. The history gear now offers **Model defaults** even with an empty history. Existing settings and sessions need no migration.

**Upgrading from 0.4.0 to 0.4.1.** Update all MCP processes sharing a history directory and reopen live cards. Next-turn settings use `.next-permissions.json` in the turn directory. No migration is needed. Older builds ignore the settings and may refuse to move conversations containing the file.

**Upgrading from 0.3.x to 0.4.0.** Keep your existing configuration, permissions and history directories. Projects use the working directories already recorded in history. The first manual edit saves separate local metadata. If you roll back, older builds can still read conversations but may refuse to move or delete records containing `.replay-v1.json`. Use 0.4.0 or later to manage those records.

If you used a 0.2.0 development build, start a new session to try the default manual review mode. Existing sessions keep their approval settings and can resume without migrating your history.

Reload your MCP server and reopen the inline card or replay page to load the updated interface. For cross-client sidebar replay, confirm both clients point to the same state directory and history scope.

- **Source installs**: Wait for active tasks to finish and resolve pending messages. After updating source, rebuild per [Quick Start](README.md#quick-start) and reload each MCP server using that directory. Restarting loses undelivered queued messages; reattach old cards with the existing `task_id`.
- **Portable bundles**: Verify state and readable record paths before switching install directories or history scopes. See [Upgrade, Rollback, and Disable](docs/portable.md#upgrade-rollback-and-disable).
