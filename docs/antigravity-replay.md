# Collaboration history in the Antigravity sidebar

**English** | [简体中文](zh-CN/antigravity-replay.md)

In an Antigravity App that supports standalone entrypoints, choose **Plugins → Collaboration history** in the left sidebar to open the full-page view. Pick a recent session or enter a full conversation ID or task ID to inspect public collaborations started from Codex, Antigravity, or other clients. See [Collaboration history](reference.md#collaboration-history) for archiving, restoring from the MCP trash, refresh and private-turn rules.

Inline chat cards and the replay page share [answer formatting and display settings](reference.md#attaching-and-display). After reloading an updated MCP server, reopen the replay page to render math formulas in historical answers.

If installing as a plugin, both the repository root and portable runtime bundle include standard `mcp.json` and native `mcp_config.json`; the loader picks one. Do not register the server twice if you already configured it manually. You can validate the manifest in the plugin directory with `agy plugin validate .` (note that validation does not confirm whether desktop menus have loaded).

[Interface language](reference.md#interface-language) follows the client when available. If the client supplies its locale only when the page opens, the sidebar label may still follow the system. To pin both to English, set `AI_COLLAB_LOCALE=en` on the existing server, reload it and reopen **Plugins → Collaboration history**. Saved records stay in place.

## Entrypoint Declaration

Per the [Antigravity MCP Apps documentation](https://antigravity.google/docs/mcp-apps.md), left-sidebar full-page views use `global` and invoke the tool with `{}`. For Antigravity, the server registers the standalone view only when the client negotiates both `io.modelcontextprotocol/ui` and `com.google.antigravity/ui` with the `global` entrypoint. Clients advertising only standard inline cards do not receive this entry, while `show_collaboration` remains available in chat.

Although Codex and Antigravity use different entrypoint declarations, the server shares the same [history controls and paging logic](development.md#sidebar-replay-and-math-typesetting).
