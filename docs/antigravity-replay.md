# Antigravity history and side pane

**English** | [简体中文](zh-CN/antigravity-replay.md)

In an Antigravity App that supports standalone entrypoints, choose **Plugins → Collaboration history** in the left sidebar to open the full-page view. Pick a recent session or enter a full conversation ID or task ID to inspect public collaborations started from Codex, Antigravity, or other clients. See [Collaboration history](reference.md#collaboration-history) for archiving, restoring from the MCP trash, refresh and private-turn rules.

Inline chat cards and the replay page share [answer formatting and display settings](reference.md#attaching-and-display). After reloading an updated MCP server, reopen the replay page to render math formulas in historical answers.

Use **Settings → [Model defaults](reference.md#context-and-permissions)** in history or the side pane’s directory to configure a platform and model before starting a conversation.

## Follow a collaboration in the side pane

On a host advertising `aux_pane`, look for **Collaboration panel** in the side pane menu. Select a public conversation, then choose **Connect live**. Browsing alone starts no subscription. Once connected, the pane uses the live card’s sync, stop, approval and interjection rules. Messages can go only to that conversation’s recipient. A separate tab cannot reliably identify the original initiating chat.

Once connected, **Display settings → Keep syncing** starts on for this side pane. Turn it off to use the [ordinary idle pause](reference.md#inline-collaboration-cards). A new live attachment resets the switch.

**Back to history** disconnects the view and clears unsent input. The task continues. If an interjection is queued, withdraw it or wait for delivery before leaving. The left sidebar stays available for history and the in-chat card still works independently.

## Installation and language

If installing as a plugin, both the repository root and portable runtime bundle include standard `mcp.json` and native `mcp_config.json`; the loader picks one. Do not register the server twice if you already configured it manually. You can validate the manifest in the plugin directory with `agy plugin validate .` (note that validation does not confirm whether desktop menus have loaded).

[Interface language](reference.md#interface-language) follows the client when available. If the client supplies its locale only when the page opens, the sidebar label may still follow the system. To pin both to English, set `AI_COLLAB_LOCALE=en` on the existing server, reload it and reopen **Plugins → Collaboration history**. Saved records stay in place.

## Entrypoint Declaration

Per the [Antigravity MCP Apps documentation](https://antigravity.google/docs/mcp-apps/), left-sidebar full-page views use `global` and invoke the tool with `{}`. For Antigravity, the server registers the standalone view only when the client negotiates both `io.modelcontextprotocol/ui` and `com.google.antigravity/ui` with the `global` entrypoint. Clients advertising only standard inline cards do not receive this entry, while `show_collaboration` remains available in chat.

The same two extensions can advertise `aux_pane` independently of `global`. The separate app-only `pane_collaboration` entry accepts `{}`. The inline tool has no side pane entrypoint. The host controls the actual menu and tab behavior.

Although Codex and Antigravity use different entrypoint declarations, the server shares the same [history controls and paging logic](development.md#sidebar-replay-and-math-typesetting).
