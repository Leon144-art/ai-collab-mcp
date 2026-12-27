# Tool & Configuration Reference

**English** | [简体中文](zh-CN/reference.md)

[Quick start](../README.md) · [Client setup](#connecting-clients) · [Recipients](#recipient-platforms) · [Model allowlist](#model-allowlist) · [Tools](#conversation-tools) · [Permissions](#context-and-permissions) · [Sessions and records](#sessions-history-and-usage) · [Views](#viewing-conversations-and-records) · [Intervention](#user-interaction-entry) · [Recovery](#state-concurrency-and-recovery)

Register the MCP server in the client you use to start a collaboration. Choose the recipient separately for each task. For example, to request a Codex review from Antigravity, generate the `antigravity` client configuration and set `provider` to `codex`. A platform can play either role.

Platform and model names in examples illustrate parameter syntax only. Source paths are relative to the repository root.

## Connecting Clients

From the install directory, choose the row for your initiating client. The script prints a snippet with absolute paths to Node and the server entry point. Merge only the `ai-collab` entry and keep other services. Client names link to the manual templates.

| Initiating client | Generate configuration | Where to merge |
| --- | --- | --- |
| [Codex](../examples/codex.toml) | `node scripts/client-config.mjs codex` | `mcp_servers.ai-collab` |
| [Claude Code](../examples/claude-mcp.json) | `node scripts/client-config.mjs claude` | `mcpServers.ai-collab` |
| [Antigravity](../examples/antigravity-mcp.json) | `node scripts/client-config.mjs antigravity` | `mcpServers.ai-collab` |
| [DeepSeek Harness](../examples/dsh-mcp.json) | `node scripts/client-config.mjs dsh` | Merge `servers.ai-collab` into `mcp-manager.config.servers` |

For a temporary Claude Code session:

```bash
claude --mcp-config /absolute/path/to/local-claude-mcp.json
```

The repository ships `plugin.json`, `mcp.json`, and Antigravity's native `mcp_config.json`; plugin loaders pick one manifest. Do not register twice if you configured the server manually. Ordinary MCP setups do not require plugin installation—use absolute paths when registering directly, since `${PLUGIN_ROOT}` expansion depends on plugin hosts.

Reload the server and check for the [seven conversation tools](#conversation-tools). The client uses additional [app-only tools](#app-only-tools) depending on host capabilities and local settings. Clients using the same state directory and [history scope](#history-scopes-and-per-conversation-cleanup) share records.

### Interface language

Choose a language for each MCP server. The setting covers tool titles, the inline card, sidebar history, local viewer, interaction controls and attachment confirmation. The plugin uses the same server. It does not translate conversation text, file names, tool output or upstream errors. Model selection, the native Codex thread group and saved conversations stay unchanged.

| `AI_COLLAB_LOCALE` | Result |
| --- | --- |
| Unset or `auto` (default) | Follow the client's interface language when available, then the system locale. |
| `en` | Always use English, including **Collaboration history**. |
| `zh-CN` | Always use Simplified Chinese. |

The server uses the language supplied at connection time for tool titles and the sidebar entry. A client can also supply a language for an individual request. Cards and history check the host's interface language again when they open. If the host supplies it only at that point, the sidebar label may still use the system language. The local viewer uses the language of the request that opened it. An independently launched `npm run interact` window uses its own environment.

The server checks `LC_ALL`, `LC_MESSAGES` and `LANG` in order, using the first nonempty value. If all three are absent, it uses the runtime's default locale. English tags such as `en_US.UTF-8` select English. Chinese tags select Simplified Chinese. Unsupported client languages fall through to the system, and unsupported system languages fall back to Simplified Chinese.

For a new setup, append the language to the configuration command, for example `node scripts/client-config.mjs antigravity en`. The same option works with `codex`, `claude` and `dsh`. The command prints a snippet and never writes client settings.

For an existing setup, add only the variable to the `ai-collab` server's `env`. In Codex TOML, put `AI_COLLAB_LOCALE = "en"` under `[mcp_servers.ai-collab.env]`. In JSON, add `"AI_COLLAB_LOCALE": "en"` inside the existing `env` object. Preserve other variables. Reload the MCP server and open a new card or reopen the sidebar. An already open page keeps its language. Start a separate operator window with `AI_COLLAB_LOCALE=en npm run interact -- <task_id>` in a POSIX shell.

Servers using different languages can share the same history. Read-only browser windows are reused within each language. A language change never starts a model.

### Starting a Codex Collaboration from Antigravity

Merge the output of `node scripts/client-config.mjs antigravity` into Antigravity per [Connecting Clients](#connecting-clients). Because Codex is the recipient, install and sign in to Codex CLI on the machine running the MCP server, enable the target Codex model in your [Model Allowlist](#model-allowlist), and verify with `get_collaboration_guidance({"topic":"targets","recipient":"codex"})`. Antigravity App hides app-only tools (the CLI may still list them—never call internal page tools directly). Antigravity App versions with standalone entrypoints expose public history under [Plugins → Collaboration history](antigravity-replay.md).

When the user asks to watch a review inline in chat, call [`start_task`](#start_task) (replacing placeholders with the user's chosen model and project directory):

```json
{
  "provider": "codex",
  "model": "<allowed Codex model>",
  "cwd": "/absolute/path/to/project",
  "prompt": "Perform a read-only review of the changes in this project and list findings, evidence, and suggested fixes.",
  "access": "read-only",
  "view": "inline"
}
```

Once `task_id` returns, attach the card per [Inline Collaboration Cards](#inline-collaboration-cards), wait once for the answer with [`get_task`](#get_task), summarize for the user, and use [`continue_task`](#continue_task) for follow-ups on the same session.

## Recipient Platforms

[Codex](#codex) · [Claude Code](#claude-code) · [Antigravity](#antigravity) · [DeepSeek Harness](#deepseek-harness)

The `provider` field selects the native CLI. Install and sign in to the CLIs you plan to call. If the host cannot find a binary on `PATH`, set its absolute path in the [server environment](#state-concurrency-and-recovery). Check the [model allowlist](#model-allowlist) separately.

### Codex

Use `provider: "codex"`. The default path uses `codex exec`. Select `single-use` for an ephemeral session. You can also [attach an idle session](#attach-an-existing-session).

#### Codex Native Collaboration

Starting a new task with `provider: "codex"`, `context_mode: "native"`, and default `session_policy: "resumable"` uses [Codex App Server](https://learn.chatgpt.com/docs/app-server). `view` independently chooses cards, web viewer, or background (`view: "native"` does not switch transports). Because native context loads local config, external tools, and hooks, never switch to `native` solely to show a sidebar thread. Default `clean`, `single-use`, and existing `exec` sessions stay on `exec`.

- **Grouping**: Newly created native threads are titled and placed into the native collaboration group in the sidebar (creating the group under its own lock if absent). Name collisions, long lists, or API errors keep the task running without retrying the model (max 10 pages × 100 groups, 3-second shared budget). Check `transport`, `sidebar.title`, `sidebar.grouped`, and any error via `get_task` with `details: true`. Desktop sidebars may refresh with a slight delay after cross-process moves.
- **Titling**: Explicit `session_name` is used verbatim; otherwise the opening prompt line is shortened and, when both models are known and fit, suffixed with `Initiator → Recipient` (e.g. `Check charts · Gemini 4 Hydrogen → GPT-6.3 Astra`) with zero extra model calls. Continuations never rename or regroup. Provide an explicit safe title for sensitive tasks.
- **Resumption**: Each turn spawns one stdio subprocess using the same native ID and `excludeTurns: true` (without re-reading full history). Codex Desktop may note the thread is busy in another app while generating; wait for the turn to finish before taking over in Desktop, or use card mid-turn corrections.

### Claude Code

Use `provider: "claude"`. The `claude` CLI defaults to safe mode in this adapter and keeps local authentication. Resumable and single-use sessions are supported. Enable `shell` explicitly for Bash. For manual compaction, [control_session](#control_session) accepts a focus instruction.

### Antigravity

Use `provider: "antigravity"` with the `agy` CLI. This adapter supports resumable sessions. Single-use sessions and manual compaction are unavailable. The `web` switch controls URL reads. See [Context and Permissions](#context-and-permissions) for independent search and shell networking.

#### Antigravity Native Terminal

Verified on macOS with `agy` 1.6.3 for first turns and continuations (`"view": "native"`). Opens macOS Terminal.app to watch the interactive `agy` session (reusing the window on resume, reopening if closed). Display-only: closing the window does not cancel the task (`cancel_task` does). Uses 94×32 viewport; full Q&A remains in local records/web viewer.

Uses macOS `Terminal`, `osascript`, `expect`, and `nc` (may request Automation permission on first run). Empty directories may auto-confirm `agy`'s folder-trust prompt after verification; non-empty untrusted projects must be trusted in `agy` manually. Never auto-approves tool/login prompts; rejects inputs starting with `/` or `!` or containing terminal control characters. Uses [agy session settings](https://antigravity.google/docs/cli/reference/) for a [statusLine command](https://antigravity.google/docs/cli/statusline/) without editing global configs or project hooks. Tool traces/usage are not backfilled to web views—use `view: true` if you need detailed traces stored.

### DeepSeek Harness

Set `provider: "dsh"`. Use a version of `dsh` that supports `headless --patch --json`. Keep `dsh-readonly.yml` next to the built worker. Set `AI_COLLAB_DSH_BIN` to the absolute path of `dsh` if needed. Save credentials for `deepseek-official` in DSH Models or set `DEEPSEEK_API_KEY` in the MCP server environment. The bridge passes this key only to DSH by default. Its temporary profile enables the built-in credentials plugin, which prefers saved credentials. The global headless profile stays unchanged.

Enable the policy and set `"dsh": {"deepseek-official/deepseek-flash": true}` under `models`. Pass this ID as `model`. The underlying version of the alias may change.

DSH supports only clean, read-only, resumable sessions. Read access may extend beyond the working directory. Web tools, shell, workspace writes, effort overrides and native viewing are unavailable. The viewer shows tool status and the final answer. Usage covers only the last reported step.

## Model Allowlist

The external policy file defaults to `~/.config/ai-collab-mcp/model-policy.json`. The server reads this file read-only; on first install, create it manually based on [examples/model-policy.json](../examples/model-policy.json). The server never creates, repairs, or enables it automatically. The top-level switch starts off:

```json
{
  "version": 1,
  "enabled": false,
  "models": {
    "dsh": {"deepseek-official/deepseek-flash": false},
    "codex": {"gpt-6.1-sol": true, "gpt-6.2-sol": true},
    "claude": {"claude-opus-5-5": true, "claude-sonnet-5-5": true}
  }
}
```

- Top-level `enabled: false` disables all models. After manually setting it to `true`, each target model entry must also be `true`.
- Setting a model to `false` disables it; unlisted models are also rejected. Policy entries control invocation permission only and do not verify account eligibility.
- New tasks must explicitly select a platform and model. Reuse a clear, still-applicable choice from the current chat; otherwise ask first. Allowlists and local defaults are not user selections. Continuations reuse the original model. New models must be enabled individually by the user.
- Missing, unreadable, or malformed policies reject all runs. Checked on new starts, resumes, and right before workers spawn CLIs; never overridable via task arguments. When rejected, the user adjusts the file manually—AI agents must not edit it, redirect it, or switch models to bypass a refusal.
- Edits take effect without restarting MCP. Running workers re-check roughly once per second and terminate the CLI process group if disabled or invalid (escalating to `SIGKILL` after 2 seconds). Already-sent requests and consumed quota cannot be undone.

Call `get_collaboration_guidance` with `topic: "models"` or request the full response to see the active switch, allowlist and file path. The tool cannot edit the policy. History queries and `cancel_task` remain available when the switch is off.

This policy enforces MCP-server-side model gating. Terminals, source files, and native CLIs under the same OS user remain governed by their own permissions; it does not provide OS isolation or control provider-internal routing or auxiliary CLI requests. If native events report an unauthorized model, the worker stops the process.

If the policy blocks an otherwise resumable task, `get_task` reports `cannot_continue_reason: "model_access_denied"`.

### User Permission Limits

Optional. Add a top-level `limits` object to a version 1 policy file (replace placeholders with actual allowed model IDs):

```json
{
  "limits": {
    "global": { "workspace_write": false },
    "providers": { "antigravity": { "shell": false } },
    "models": { "claude": { "MODEL_ID": { "native_context": false, "web_tools": false } } }
  }
}
```

Every layer is optional. Any `false` at any layer denies that capability; `true` never overrides a `false` in another layer or authorizes a new model. Unknown keys, providers, or non-boolean values invalidate the entire policy. Query `get_collaboration_guidance` with `{"topic":"targets"}` to inspect merged limits per allowed model. Upgrade all clients and workers sharing the policy file before adding `limits`.

| Field | When `false` |
| --- | --- |
| `workspace_write` | Rejects workspace writes. Use `access: "read-only"` to narrow the next turn. |
| `shell` | Disables shell tools. Because Codex's built-in shell cannot be disabled individually by this bridge, Codex launches and continuations are rejected. |
| `web_tools` | Disables bridged web tools. On `agy`, controls URL reading only and cannot guarantee disabling standalone search. Shell networking is controlled separately. |
| `native_context` | Rejects `context_mode: "native"`. Independent of `view: "native"`. |

Explicitly requesting a denied capability throws an error. Default and inherited optional tools narrow automatically and do not silently widen later if limits relax. Limits apply across new starts, continuations, inline cards, user interaction, and native controls, and are checked both before launch and during execution (revoking an in-use permission stops execution). History reads remain available. Native configs, hooks, and other processes under the same OS account remain separate.

<a id="initiator-preparation-and-task-management"></a>

## Conversation Tools

[get_collaboration_guidance](#get_collaboration_guidance) · [start_task](#start_task) · [get_task](#get_task) · [continue_task](#continue_task) · [cancel_task](#cancel_task) · [control_session](#control_session) · [show_collaboration](#show_collaboration)

Start with `start_task` and retrieve the result with `get_task`. Skip the second call if you already waited for and received the full answer. Use `continue_task` for a follow-up.

<a id="get_collaboration_guidance-on-demand"></a>

### get_collaboration_guidance

Query `{"topic":"targets"}` to read only the external allowlist and list allowed model IDs per platform (optionally scoped with `recipient`). To include local config changes:

```json
{"topic":"targets","recipient":"codex","include_model_config":true}
```

This lists allowed models, saved local defaults, whether defaults are allowed, and locally discovered disallowed models without probing logins or remote availability. The server always requires an explicit `model` and never persists "last chosen" across chats.

List registered adapters and their last verified versions without launching a CLI or reading local observations.

```json
{}
```

For the capabilities of one recipient, specify its platform.

```json
{"recipient":"claude"}
```

| Capability Status | Meaning |
| --- | --- |
| `instruction_only` | Prompt instruction to the model, not a hard underlying read boundary |
| `native_tool` | Enforced by the platform's file tools; inspect exact scope |
| `native_sandbox` | Enforced by native process sandbox; distinguish read vs. write |
| `tested` | Verified on the recorded version and OS |
| `configured_not_tested` | Native flags passed, but denial behavior not yet live-tested |
| `not_integrated` | Not integrated in this adapter; cannot be treated as available |

To plan a collaboration, specify both roles. The response includes collaboration guidance, platform capabilities and any local observations. Set `include_observations: false` to skip the observations.

```json
{"initiator":"codex","recipient":"claude"}
```

To request observations alone, use the following call. Observation files are optional and stay with the initiator unless it explicitly shares selected material.

```json
{"initiator":"codex","recipient":"claude","topic":"observations"}
```

Choose a single `topic`, `capability` or `operation`. Topics include `targets`, `observations` (requires both roles), `models`, `efforts` (requires `recipient` and `model`), `permissions` and `delivery` (waiting, timeouts and view defaults).

Use `include_model_config: true` with `targets`, `models` or a full query to inspect supported local defaults and model settings. Antigravity discovery may run `agy models` and use the network.

```json
{"recipient":"claude","include_model_config":true}
```

### start_task

Starts a turn and returns `task_id` immediately by default. Choose a [recipient](#recipient-platforms) and [model parameters](#model-parameters). Read [Attach an Existing Session](#attach-an-existing-session) before using `resume_session_id`.

```json
{
  "provider": "claude",
  "cwd": "/absolute/path/to/materials",
  "model": "claude-opus-5-5",
  "prompt": "Review derivation.md in cwd. Report concrete errors, reasoning, and open conditions. Review only; do not edit."
}
```

Required fields: `provider`, `model`, `cwd` (existing absolute directory), `prompt`. Defaults: `access: "read-only"`, `context_mode: "clean"`, `session_policy: "resumable"`, `timeout_seconds: 600` (range 5–3600 seconds). Every turn is explicit.

To prevent duplicate first turns across reconnects, pass a client-generated UUIDv4 as `request_id` (becomes lowercase `task_id`). Already-used IDs in the same state directory are rejected even if the prompt changed; after disconnecting, query `get_task` with that ID. Omitting `request_id` generates a fresh random ID. Deleting local state removes this duplicate protection.

Usually omit `session_name` so native clients title the session (except in [Codex native mode](#codex-native-collaboration)). Keep user-supplied titles verbatim; custom titles must be single-line, ≤ 80 UTF-16 code units, and may be visible to the recipient. On first launch of resumable sessions, Claude Code uses `--name` while `codex exec` and `agy` prepend `【title】` to the opening message without extra model calls; continuations never overwrite manual renames.

Start and continue responses return only `task_id` and `status` by default (plus inline/view hints when applicable). There is no round cap or bridge idle expiry; legacy `maxRounds` no longer blocks continuations. Concurrency defaults to 2 and errors explicitly when full rather than silently queuing or retrying.

#### Attach an Existing Session

Pass `resume_session_id` to `start_task` for an idle Codex or Antigravity session (UUID) or a DSH session (`session-UUID`). Verify the working directory and make sure no other client is writing to that session. Use clean, read-only, resumable mode and a plain first prompt of up to 600 UTF-16 code units. Omit `context` and `session_name` and avoid `view: "native"`.

Review the destination, sender model if supplied, tools and first message in the [approval card](#permission-changes-and-live-approval). DSH applies the selected model and read-only settings. Replies and tool records appear only after the CLI confirms the requested ID. If the attempt ends without confirmation, check whether the native session received the message before retrying `start_task` with fresh approval. If you use `request_id`, generate a new one.

After attachment, pass the latest `task_id` to `continue_task`. Prior native history can influence the answer. The bridge records new turns from attachment onward. Desktop synchronization depends on the client. The bridge cannot prevent other clients from writing to the same native session.

#### Model Parameters

Check parameters by recipient. Model authorization and locally available effort levels are separate checks.

| Parameter | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `model` | Native model ID | Prefer full ID; short aliases resolve via explicit local mapping or unique match | Native model ID (preserves built-in effort suffix) | [`deepseek-official/deepseek-flash`](#deepseek-harness) |
| `effort` | Looked up by ID in local model catalog | Parsed from `claude --help` | Parsed from `agy --help`, combined with `agy models` variants when probed | Unsupported |
| `verbosity` | `low / medium / high` | Unsupported (`--verbose` is logging) | Unsupported | Unsupported |
| `reasoning_summary` | `auto / concise / detailed / none` | Unsupported | Unsupported | Unsupported |
| `auto_compact_tokens` | Native compaction threshold | Native `--autocompact` threshold (100,000–1,000,000) | Unsupported | Unsupported |
| `inherit_model_config` | Reads whitelisted settings by default | Reads per-model saved settings and whitelisted model env vars | Reads local model settings | Fixed profile, no local model settings |

**Querying effort levels on demand**

Pass `effort` directly when known, or query a specific model via `get_collaboration_guidance`:

```json
{"topic":"efforts","recipient":"codex","model":"gpt-6.3-astra"}
```

`effort_levels` lists options from `source`, with `scope` explaining coverage:

- `model`: Declared for that ID in Codex's local catalog (may include long-running modes without proving CLI activation).
- `model_id`: Fixed-effort ID listed by `agy`; `listed_variants` lists sibling variants under the same base model. The server never synthesizes suffixes or swaps models.
- `cli`: Generic options from local CLI help; individual models may support a subset or reject the flag.
- `unknown`: No recognized effort metadata (`effort_levels: null`); valid explicit values pass straight to the CLI.

New tasks validate known Codex levels, CLI options, and `agy` fixed suffixes, failing explicitly on conflict without auto-downgrading. Codex refreshes `models_cache.json` on file changes; CLI help caches for 5 minutes per process (watching absolute binary mtimes, 5-second failure cooldown); `agy models` caches for 60 seconds and is only called during explicit effort/discovery queries. Launches and resumes never fetch remote model lists, and omitting `effort` on `continue_task` does zero effort probing.

Example passing explicit effort:

```json
{
  "provider": "claude",
  "cwd": "/absolute/path/to/materials",
  "model": "claude-opus-5-5",
  "effort": "medium",
  "prompt": "Self-contained task and output requirements"
}
```

Explicit values override saved per-model defaults. On Claude, both the CLI flag and env var are pinned because the env var can otherwise override the flag. First-turn resolved parameters and whitelisted setting snapshots persist on the task and are reused on continuations (set `inherit_model_config: false` to skip personal defaults; `clean` still inherits whitelisted model settings while excluding permissions, hooks, endpoints, keys, and memory).

With `get_task(..., details: true)`, `model_parameters` reports resolved inputs, sources, snapshot status, `reported_model` (only when actually reported by the CLI), and `model_report` (`matched`, `different`, `reported`, or `unreported`). `matched` and `different` compare the reported and invoked IDs as strings. Aliases or version suffixes can cause differences. This cannot independently verify the provider's underlying model. API-only parameters (`temperature`, `top_p`, `max_tokens`) and unintegrated features are strictly rejected.

### get_task

Use metadata queries for checks and lookups. They return immediately, without answers, prompts or diagnostics.

| Goal | Arguments |
| --- | --- |
| Count started work across clients sharing this state directory | `{"status":"active","count_only":true}` |
| Find up to three matching task IDs | `{"title":"coupon","model":"gemini","status":"completed","limit":3,"fields":["task_id"]}` |
| Check one known task | `{"task_id":"<task-id>","fields":["status"]}` |

- `active` includes `starting` and `running`. These three filters check launch candidates directly, including older conversations. Preflight requests waiting for approval have no worker yet. Check those by ID with `include_result:false`.
- Other filters search **Recent** in reverse index order, one latest turn per conversation. Each request checks up to 20 candidates within 32 KiB. `title` and `model` match substrings ignoring case. `provider` and terminal `status` match exactly. Filters combine. `limit` caps results at 1–20. Use `next_cursor` as `cursor` with the same filters to request another page, even after an empty page. History counts cover only that page.
- Select `task_id`, `conversation_id`, `status`, `round`, `provider`, `model`, `title` or `created_at`. With a known ID, use `fields` alone or add the expected `conversation_id`. Do not combine these queries with waits, views, result selectors or `details`.
- `incomplete:true` indicates missing or unreliable metadata. An uncertain count returns `null`. This can happen before the first launch after upgrading a large store, or with a missing checkpoint. Keep clients on the same server version. A count alone cannot establish that it is safe to replace a running service.

`start_task`, `continue_task`, and `control_session` return `task_id` immediately by default. Add `wait_until_done: true` to wait until completion in the same call, or `wait_seconds` (0–45) for a short wait (mutually exclusive). Waiting runs after releasing the launch lock so other clients stay responsive.

Once you have a `task_id`, fetch the answer with a single call:

```json
{"task_id":"<task-id>"}
```

Passing `task_id` alone waits until the task stops using local directory watching plus a 1-second health fallback (skipping unchanged JSON reads and making zero extra model calls). Set `include_result: false` for status only, or `wait_seconds: 0` / `wait_until_done: false` for an immediate read. Explicit body, range, section, index, or detail queries also return immediately unless waiting is requested. Omitting `task_id` returns the 20 most recent tasks.

Disconnecting stops only the wait—not the background worker; use `cancel_task` to stop work, or reconnect and call `get_task` again with the same `task_id`. Because stdio MCP uses a pending tool response without unsolicited model wakeups, configure client tool timeouts above max task runtime (up to 3600 s; e.g. `tool_timeout_sec = 3660` in the Codex `[mcp_servers.ai-collab]` section). Query `get_collaboration_guidance({"topic":"delivery"})` for delivery settings.

Running tasks return status by default. Request partial text explicitly if needed. Stopped replies up to 8,000 UTF-16 code units (`AI_COLLAB_INLINE_RESULT_CHARS`) return verbatim; larger replies return `output_total_chars`, a locally extracted Markdown `result_index` (ignoring fenced-code headings, splitting huge sections into Unicode-safe slices, zero model calls), and retrieval hints while keeping the full body stored locally.

Standard errors truncate to 384 UTF-16 code units (128 in list summaries, flagged with `error_truncated`); use `details: true, include_result: false` for full saved diagnostics.

For saved diagnostics without returning the answer again, request metadata only.

```json
{"task_id":"<task-id>","details":true,"include_result":false}
```

Each line below is a separate request.

```jsonl
{"task_id":"<task-id>","include_result":true}
{"task_id":"<task-id>","sections":["s2","s5"]}
{"task_id":"<task-id>","output_offset":12000,"output_limit":90000}
{"task_id":"<task-id>","index_offset":24}
```

`include_result: true` alone returns the full saved reply. Choose `sections` to merge overlapping selections in source order, or request a range with `output_offset` and optional `output_limit` (omit the limit to read to the end). Offsets count UTF-16 code units. Ranges expand to preserve surrogate pairs. Continue at the returned `next_offset`.

Sections and index pages are available after the task stops. For another index page pass `result_index.next_offset` as `index_offset`. Keep section, range and index requests separate. None can be combined with `include_result: false`.

Marking a turn `completed` requires normal CLI exit, native turn-completion confirmation, and a non-empty reply; missing confirmation marks the turn failed while preserving partial text and resumable session IDs. Status values: `starting`, `running`, `completed`, `failed`, `cancelled`, `timed_out`.

### continue_task

Pass new instructions in `prompt` and optional new evidence in `context`; the native session preserves prior turns.

```json
{"task_id":"<latest-stopped-task-id>","prompt":"Check paragraph 3 of the source and reconsider your second point."}
```

Returns a new `task_id` on the same platform, `cwd` and model while incrementing `round`. [Session permissions](#permission-changes-and-live-approval) carry over unless explicitly changed. Only the latest stopped resumable turn may be continued (at most one child per parent). Cancelled, timed-out, or failed turns remain resumable if a native session ID was captured; `single-use` sessions cannot resume.

To change reasoning effort from this turn onward, pass `effort` (e.g. `{"task_id":"…","prompt":"Recheck edge cases.","effort":"high"}`). Subsequent turns inherit the new level; omitting `effort` inherits the previous turn without re-reading local defaults. Uses the same validation rules as [Model Parameters](#model-parameters) and rejects conflicting fixed-effort Antigravity model IDs without swapping models.

### cancel_task

```json
{"task_id":"<running-task-id>"}
```

Requests cancellation and stops the worker's CLI process group (escalating to `SIGKILL` if ignored). Confirm final status with `get_task`. Completed file edits are not rolled back.

<a id="control_session-on-demand-native-operations"></a>

### control_session

Query operation capabilities with `get_collaboration_guidance` without reading observations or model settings or starting a CLI.

```json
{"recipient":"claude","operation":"compact"}
```

Call `control_session` for manual native compaction on the latest stopped resumable turn.

```json
{"task_id":"<latest-task-id>","operation":"compact","options":{"focus":"Keep goals, settled decisions, and open items"}}
```

Creates a new `task_id` tracked with `get_task` / `cancel_task` and resumable afterward; may consume quota and follows all policy, concurrency, and timeout checks.

| Platform | Native Compaction Path | Options & Boundaries |
| --- | --- | --- |
| Codex | Short-lived App Server: `thread/resume` → `thread/compact/start` | `options` must be `{}`; allowed only on `native` sessions (`clean` sessions are rejected explicitly rather than silently downgraded); requires thread compaction item + successful turn completion |
| Claude Code | Resumes session and sends native `/compact` | Optional single-line `options.focus` (≤ 4,000 chars); safe mode, tools disabled; requires manual `compact_boundary` event to confirm success |
| Antigravity | Unavailable | Manual compaction is unavailable |
| DeepSeek Harness | Unavailable | Manual compaction is unavailable |

The Codex and Claude Code paths are verified against official protocols and mock CLIs (plus Codex live init/exit); real quota-spending compaction has not been live-tested and is marked accordingly in capability queries. Generic success without native compaction evidence never reports compaction success.

### show_collaboration

Attach a live card to an existing `task_id` in a client with MCP Apps support. Supply `initiator_model` if known. Attaching a card does not start a model.

`allow_input` defaults to `true`. Input is available on the latest public turn of a resumable session while it starts or runs, or after a successful or failed turn with a resumable session ID. A single-use session has no input box. Set `allow_input: false` to make just this card read-only. To change modes, attach a new card to the same task. Existing cards keep their setting. Sidebar history has no composer or approval controls.

A writable card previews permissions on initial load, turn changes, full refreshes and updates from another live card on the same server. Normal streaming updates, history pages and read-only cards skip this check. The server rechecks permissions at launch. See [Card Interjections and Undo](#card-interjections-and-undo) for steering and queued messages.

```json
{"task_id":"<task-id>"}
```

When a start or follow-up returns `"view":"inline"`, reuse a visible card that is still syncing. Call this tool once if a new card is needed. Retrieve the answer with `get_task`. For display, paging and resuming, see [Inline Collaboration Cards](#inline-collaboration-cards).

## Context and Permissions

Parent chat history is never forwarded automatically. Platform capabilities live in [src/platforms.ts](../src/platforms.ts), separate from optional local `guidance/<platform>.md` observations (cached lazily once per platform in the MCP process; restart MCP after edits; inaccessible to workers). Recipients receive only short execution rules, permission summary, and explicit `prompt`/`context`.

Set `require_verified_read_boundary: true` to reject launches without a verified native file-read boundary. No current adapter qualifies. Codex, Antigravity and DSH lack an integrated read boundary. Claude Code's tool-level directory restrictions remain unverified. Both starts and continuations reject unimplemented fields like `allowed_read_paths`.

`clean` (default):

- **Codex**: Skips user config and `execpolicy`, disables memory read/write and project `AGENTS.md` injection per run, marks `cwd` untrusted per run without writing user config; preserves CLI login.
- **Claude**: Uses `--safe-mode` to skip memory, `CLAUDE.md`, plugins, external MCP, and slash skills while keeping login auth.
- **Antigravity**: Denies MCP tool calls; native CLI may still load global/workspace rules and hooks even in `clean`.
- **DeepSeek Harness**: Uses a temporary read-only profile with native credentials and file reads. Only `clean` is supported.

`native` retains native platform context (on Codex, configs, MCP, and hooks may run outside the built-in sandbox—keep `clean` for reliable write containment). Neither mode guarantees reading only files inside `cwd`; isolate materials in a dedicated directory for blind independent reviews.

The table shows workspace access with `approval_mode: "deny"`. Supported new sessions default to [manual review](#native-approval-modes).

| `access` | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `read-only` (default) | Official read-only sandbox, auto-approval off | `Read`, `Glob`, `Grep` (`restricted` / `dontAsk`) | Denies `write_file(*)`; no file-read allowlist | Native read-only profile, approvals disabled |
| `workspace-write` | Official workspace-write sandbox, Auto off by default | Adds `Edit`, `Write` (`restricted` / `acceptEdits`) | `accept-edits`, keeping task tool limits | Unsupported |

Open **Collaboration history → ⚙ Settings → Model defaults** in Codex or Antigravity. You can also use the gear in the Antigravity side pane’s history list. No conversation is required.

1. Pick a **Platform** and **Model**. The list comes from enabled IDs in the local model policy. Opening it does not probe CLIs, check logins or search past sessions. A listed model may still be unavailable on this machine.
2. Choose supported web tools and optional Shell for new collaborations. Under **Default duration for card edits**, choose the initial scope for later edits on live cards.
3. Click **Save** or **Revert** before switching models. If another view saved first, reopen settings to read the latest values.

An interactive live card opens the same editor for its current model. Refresh other open cards to pick up the new duration. Existing sessions and pending changes retain their permissions and scope. Read-only inline cards offer display settings only. History cannot send messages or approve requests.

Defaults apply to new collaborations sharing the local MCP state directory. Native session attachments and continuations keep their own settings. Saving a preference never approves an action or edits model policy. Shell requests and enabling a web tool disabled in preferences still require confirmation. Provider and model restrictions always apply. Native Shell appears as built in where the client supplies it. Web switches control the tools listed below. They do not guarantee network isolation.

- Omit `web` and `capabilities` to use saved model defaults. Without a preference, the adapter enables its web tools and leaves optional Shell off. Set `web` for one turn or supply the exact `capabilities` list.
- On `continue_task`, omitting both options restores the session settings even after repeated overrides. For Claude, `web: false` also suspends inherited shell network domains for that turn. Supplying a nonempty domain list with `web: false` is rejected.
- Pass explicit `capabilities` for persistent settings. `capabilities: []` clears optional tools and leaves Codex's built-in shell available. `["shell"]` alone enables no web tools. Do not pass `web` alongside explicit web capabilities.
- On `agy`, `read_url` controls both URL reads and sandboxed command networking. Turning it off does not guarantee that standalone `search_web` or commands approved outside the sandbox are offline.

| Capability | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `web_search` | Enables `--search` (`web_search="disabled"` when off) | Enables and pre-authorizes native `WebSearch` | Standalone search toggle not integrated | Unsupported |
| `web_fetch` | Not integrated (errors if requested) | Enables and pre-authorizes native `WebFetch` | Allows `read_url(*)`, including sandbox network access when Shell is enabled | Unsupported |
| `shell` | Built-in `exec` shell retains native sandbox | Enables `Bash` with mandatory native sandbox | Starts sandboxed, offline without `web_fetch`. No `shell_network_domains` | Unsupported |

Example enabling only Claude web search:

```json
{ "provider": "claude", "model": "claude-sonnet-5-5", "cwd": "/path/to/project", "prompt": "Verify the official docs and cite sources", "capabilities": ["web_search"] }
```

Enable `shell` when compilation or tests are needed (`access: "workspace-write"` if builds write to the workspace). Claude's `Bash` forbids unsandboxed retries; read-only `Bash` blocks workspace writes while permitting temp/runtime writes, and **its read scope is broader than restricted file tools**. Claude shell networking defaults to off; allow specific hosts via `shell_network_domains` (rejects bare `*`, accepts subdomains and ports like `["registry.npmjs.org", "*.example.com:443"]`). Only Claude with `shell` accepts a nonempty domain list. `WebSearch` and `WebFetch` grant no shell networking. Removing Claude `shell` clears inherited network domains. Query `get_collaboration_guidance({"recipient":"claude","capability":"shell"})` for capability details without spawning a CLI.

Two concurrent write tasks in the same scope targeting the same or nested directories are rejected. This includes Codex App Server Auto and Antigravity Auto with Shell, even when starting read-only. Separate Git worktrees may run in parallel. This check cannot detect hard links across unrelated directories or prevent external edits. A read-only review can overlap with writes, so use a separate copy for a stable snapshot. Child workers inherit `AI_COLLAB_CHILD` and are blocked from calling any MCP tool on this server.

### Permission changes and live approval

On a writable live card, expand **Next turn permissions** to change workspace access, live approvals and tools. Select **Unavailable** to check connection limits. Changes save locally for the next public turn in this conversation. You can leave the message box empty. The current turn keeps its permissions.

- With no edits, the panel shows which permissions carry over or return next turn. **Apply edits to** appears when you change workspace access, approvals, tools or Shell domains. **Next turn only** restores the previous session values afterward. **Rest of session** keeps this edit until changed. Extra read paths always expire after one turn.
- For example, if web fetch is already on and you enable Shell for one turn, the following turn keeps web fetch and turns Shell back off. Choosing **Rest of session** for that edit keeps Shell on. To preselect this duration for future edits, save it under **Model defaults**. The initial preference is **Next turn only**. Use **Undo** to clear a pending edit before launch.
- The next public continuation picks up the saved changes even when the initiating AI calls `continue_task`. Card choices take priority for the settings you changed. An explicit tool selection replaces the tool list, including web tools.
- Saving never grants access. Expanded access still needs confirmation at launch. A stale confirmation cannot start a turn after you edit or undo the request. Refresh a stale card before editing again. The request survives a restart and stays pending if launch is declined. To switch to private chat or compact the session first, undo the request. Browsing history, syncing a note or steering the current turn leaves it untouched.

- `access`, `capabilities`, `shell_network_domains` and `approval_mode` use `permission_scope`. For tool calls the default is `session`. Pass `"turn"` to restore the previous settings on the following turn. `web` and `read_paths` always last one turn. A session's context mode stays fixed.
- The initial scope is a clean, read-only workspace with the provider's default tools, subject to the owner’s policy. Confirm native context, workspace writes, additional tools, shell domains and extra read paths. Check the recipient, directory and scope, then choose **Allow** or **Decline**. Ordinary reads and narrower permissions need no extra click. The policy and native sandbox still apply. There is no automatic retry.
- When `start_task` or `continue_task` returns `awaiting_approval`, use its `task_id` with `show_collaboration` if an interactive card is missing or paused. Reuse a syncing card. Use `get_task` once to wait or `cancel_task` to withdraw. The worker starts only after approval. When a supported card host handles live prompts (`review`, or `auto` for Claude Code and Antigravity ACP), the start or continuation returns the ID even if a wait was requested. Keep the interactive card visible and use `get_task` for the answer. Pending requests belong to that MCP connection. Opening a card late does not extend the 90-second deadline. Outstanding requests expire on disconnect or timeout. A declined start creates no turn.
- Card approval relies on a trusted Codex or Antigravity Desktop host keeping app-only calls and `_meta` separate from the model. Each card gets a one-use token for that request. The first decision invalidates every copy. This does not authenticate a person against a malicious host. Read-only cards and history have no approval controls. Other hosts deny requests requiring confirmation by default. To use the macOS system dialog instead, explicitly set `AI_COLLAB_APPROVAL=system` in the MCP server environment and reload it. There is no automatic fallback.
#### Native approval modes

**New sessions default to `review`** when the recipient supports live decisions and a review channel is available. The live card shows the available modes. Already authorized operations can run directly. Only supported requests that the CLI forwards reach you. Hard denials still apply.

- `review` sends eligible requests to you. In a trusted client, use `view: "inline"` and keep the interactive card visible. A read-only view cannot approve requests.
- `deny` rejects requests that still need approval. This is the fallback for connections without live review or hosts without a compatible approval channel.
- `auto` requires an explicit request and confirmation. The native reviewer may approve additional reads, run enabled tools and use additional quota. Only supported requests it escalates reach the card.

A single confirmation covers the requested changes. For workspace writes, Auto or expanded command access, the dialog identifies the recipient, working directory, duration and relevant risks. A later prompt for a specific tool call is a separate decision. Ordinary path requests keep their short form.

| Recipient and connection | Available modes | Live decisions |
| --- | --- | --- |
| Antigravity [ACP](https://antigravity.google/docs/ide/extensions/acp/) | `deny`, `review`, `auto` | Confirm one file read, a workspace edit when writable, or a command that Auto escalates when Shell is enabled. No persistent grants. |
| Antigravity [headless](https://antigravity.google/docs/cli/headless/) or terminal | `deny` | Request extra paths before a turn. No mid-turn approval or automatic retry. |
| Claude Code [stdio](https://code.claude.com/docs/en/permission-modes) | `deny`, `review`, `auto` | Consider one enabled tool call at a time. Keep `--restricted`, the configured sandbox and MCP restrictions. Availability of the native classifier depends on the account and model. |
| Codex [App Server](https://learn.chatgpt.com/docs/app-server#approvals) | `deny`, `review`, `auto` | Manual review accepts explicit local read paths for this turn only. Auto delegates decisions to the Codex reviewer. |
| Codex exec and DeepSeek Harness | `deny` | No interactive approvals. DSH retains its read-only profile. |

**Selection order.** For a new session, an explicit `approval_mode` wins over the owner's per-provider `approval_defaults`, followed by the project default. The owner can set `"approval_defaults": {"antigravity":"deny"}` at the top level of `model-policy.json` to keep new Antigravity sessions on the headless path. Each of `antigravity`, `claude` and `codex` is optional and accepts only `review` or `deny`. Upgrade all clients sharing the file before adding the field. Unsupported explicit modes fail before launch. The owner’s permission limits always apply.

**Existing sessions.** A continuation inherits the session mode, including `deny` on older records without a mode. Changing defaults does not change existing sessions or their transport. With `permission_scope: "turn"`, the following turn restores the session mode, or the selected default if the override was on the first turn.

#### Codex auto-review

In a native resumable session (`context_mode:"native"`, `session_policy:"resumable"`), choose **Next turn permissions → Live approvals → Native auto-review** or request `approval_mode:"auto"`. Keep **Workspace** set to **Read-only** to start in that sandbox. Select **Next turn only** or pass `permission_scope:"turn"` to limit the change to one turn.

The native reviewer may approve extra writes, commands outside the sandbox and network transfers without individual prompts, even when web search is off. An owner limit of `workspace_write:false` or `web_tools:false` blocks this mode. The bridge checks the effective sandbox, approval policy and `auto_review` reviewer before sending the prompt. Review events appear in tool details when the server emits them. To return to read-only, choose **Manual review** or **Deny requests**, then set **Workspace** to **Read-only**.

#### Antigravity sessions

- New Antigravity sessions use ACP by default on supported clients. A session-wide `deny` at launch selects headless mode. A first-turn-only `deny` keeps ACP when the following turn must restore `review`. An ACP conversation keeps its profile when switched to `deny`. Existing headless sessions, attached external sessions and `view: "native"` stay on their original path. Start a new session to use ACP. History is not imported automatically.
- With `approval_mode:"review"` and `capabilities:["shell"]`, commands start offline in the sandbox. The bridge rejects requests to leave it. Adding `web_fetch` also enables network access for sandboxed commands. Enabling web tools alone leaves Shell off.
- To request [Native Auto](https://antigravity.google/docs/sandbox/) with Shell and web access for one turn, pass `approval_mode:"auto"`, `capabilities:["shell","web_fetch"]` and `permission_scope:"turn"`. Auto can authorize commands outside the sandbox, including writes and network access, even with a read-only starting workspace or web tools off. Owner limits of `workspace_write:false`, `shell:false` or `web_tools:false` block Auto with Shell.
- If ACP escalates a supported `run_command` request, the live card shows the actual command for a one-time decision. Commands already approved or denied by the native reviewer do not prompt. Missing or ambiguous one-time grants are rejected. Earlier tests on macOS with agy 1.6.3 verified a headless sandbox read, a denied workspace write and an approved external ACP read. In Auto, a sandboxed command reached a public URL and an explicit ask rule triggered an ACP request. Card decisions were verified by replaying that request.
- Both connections accept `read_paths` for up to eight existing absolute paths per turn. On a card, enter one per line. Check the resolved targets before approving. Directory grants cover descendants, and the model gets the paths without a directory listing. Supply known filenames when Shell is off. These [rules](https://antigravity.google/docs/permissions/) add access and cannot narrow other native reads. Attach external sessions before requesting additional paths.
- Only ACP creates a native profile under `<state>/.agy-acp/<conversation-id>/`. ACP uses its own settings directory in place of `AGY_CONFIG_DIR`. The worker rewrites the settings before each turn, confirms the original session on resume and checks the model, effort and mode before sending. Credentials are never copied by the bridge. Native history and logs remain separate from the MCP archive and deletion commands. Keep the profile to resume the conversation. Unsupported clients or missing profiles fail without starting a replacement session.

Approval waits never hold the task lock. A running turn's timeout keeps counting. The bridge adds no polling, model calls or background service. Only explicit paths are resolved and checked, and ordinary card updates do not fetch policy. A grant expires for future operations. Text already read may remain in native history.

## Sessions, History, and Usage

CLIs spawn per turn and exit when finished; native session history is managed separately with no idle keep-alive processes.

| `session_policy` | Native History | Follow-up |
| --- | --- | --- |
| `resumable` (default) | Persisted by CLI | Continue with `continue_task` while history remains useful |
| `single-use` | Disabled via `--ephemeral` (Codex) or `--no-session-persistence` (Claude) | Cannot resume; results stay readable by `task_id` |

Antigravity and DeepSeek Harness support only `resumable`.

`single-use` keeps local bridge records while disabling native CLI session persistence. Provider logs and prompt caches remain under provider control. Unsupported CLIs fail explicitly without falling back to `resumable`. Start a fresh session with `start_task` for independent second opinions or unrelated tasks. `history_mode` in detailed `get_task` distinguishes `new`, `resumed`, `resume_unconfirmed`, and `session_mismatch` (which stops execution to prevent cross-branch corruption).

Check `can_continue` and `cannot_continue_reason` in `get_task` with `details: true`. A timeout or a cache miss alone does not expire the native session. Local Markdown exports cannot restore a native session that the CLI has removed.

### Message Attribution

Any platform accepts optional `initiator_model` (known model display name, never a client name) for framing, cards, and auto-titling without changing permissions. Recipients see clear origin metadata distinguishing initiating AI, direct user entry, and unverified card input.

An explicit label wins. When omitted, the server accepts a model name on that `start_task` request in `_meta` (for example `ai-collab/initiator_model`). It also accepts string hints under `openai/model`, `com.google.antigravity/model`, `model`, `modelId` or `model_id`. These optional hints depend on the host. The server never guesses from a client name, a configured default or another chat. The label is unverified and carries no authority.

Pass `details: true` (optionally with `include_result: false`) to `get_task` to inspect `route`:

- `conversation_id` is the root task ID; `message_id` is the current turn's task ID; `round` is the local turn count. Completed replies link via `reply.in_reply_to`. Native session IDs, models, and editable titles are never used to address local conversations.
- `sender` is assigned strictly by trusted entrypoints: `initiator` (MCP start/continue), `system` (native control), `user` (direct interaction entry), `card` (inline card turn), or `unknown` (legacy records). Neither prompt text nor tool args can set identity.
- [In-turn interjections](#card-interjections-and-undo) stay on the active turn's ID and round without altering the original `sender`; detailed `get_task` results report confirmed counts in `interjections`, while full entries appear in cards and readable Markdown records.
- `recipient` is `agent`, `visibility` is `conversation` (or `direct` for private turns), and `reply_required` indicates whether a reply is requested.
- `get_task`, `continue_task`, `control_session`, and `cancel_task` accept an optional expected `conversation_id` to guard against targeting the wrong thread. Clients sharing a state directory can still query those tasks. To show a viewer only one thread, use a [single-conversation link](#single-page-viewer).

### Usage Semantics

Native CLIs include system prompts and tool context, so even short prompts can show high input tokens. Compare cache hits, reported tokens, and actual billing separately. `usage_reports` keeps only CLI-reported fields with `source`, `scope`, `input_basis`, and `interim`/`final` status (preserving reported `0`, omitting unreported fields, never claiming zero usage from missing data).

| Source | `scope` | `input_basis` | Notes |
| --- | --- | --- | --- |
| Codex App Server `thread/tokenUsage/updated` | `session` | `includes_cache` | Native session `total`; in-turn steering may add inference requests |
| Codex `turn.completed.usage` | `session` | `includes_cache` | Native session cumulative snapshot—do not sum across rounds |
| Claude `result.usage` | `turn_main_loop` | `excludes_cache` | Current turn main loop; cache reads/writes listed separately |
| Claude `result.modelUsage` | `session` | `excludes_cache` | Per-model cumulative snapshot across broader query activity—not additive with `result.usage` |
| Claude `assistant.message.usage` | `last_reported_step` | `excludes_cache` | Last received step; kept as `interim` if final report never arrives |
| Antigravity `step_update.usage` | `last_reported_step` | `excludes_cache` | Interim report for the last step |
| Antigravity `result.usage` | `session` | `excludes_cache` | Final session report. Do not add step reports to it. |
| DSH `dsh.step_end.usage` | `last_reported_step` | `unknown` | The last step is an interim report. Cache accounting is unspecified. |

Never sum reports with different scopes/sources or treat CLI USD estimates as subscription billing. `timing` reports `worker_start_delay_ms`, `execution_ms`, and `first_event_ms` (usually session metadata, not first token; `null` if unknown). Resuming a session does not guarantee prompt cache hits.

### Local Markdown Records

Human-readable exports live under `conversations/`: `README.md` (index), `<conversation-id>/README.md` (turns), and per-turn Markdown files, created with `0700`/`0600` permissions and excluded from Git. Exports update at launch and completion. Export failures are logged to stderr and do not block tasks. Raw state lives under `.state/<task-id>/` (`task.json`, optional `material.json` for large prompts/context, optional `tools.bin` for large tool payloads). Back up or migrate entire directories. Viewing records never calls a model; retrieve paths via `record_path` in `get_task(..., details: true)`. To backfill or refresh exports, run the following command locally. It also works in compact mode and prints only the turn count and index location.

```bash
npm run records
```

### History Scopes and Per-Conversation Cleanup

Clients sharing a state directory share lists, public history, and resumption by default. Set `AI_COLLAB_HISTORY_SCOPE` (1–48 chars: lowercase letters, digits, `_`, `-`, starting with a letter/digit) in a host's MCP env and reload to partition state and readable copies under `.scopes/scope-<name>` without migrating existing data; unset to return. Concurrency, write-conflict checks, and `request_id` deduplication are scoped independently (use the same scope when working on the same directory). Scopes do not isolate OS users, native CLI histories, or model policy.

Run local cleanup with matching dir/scope env vars using the root task ID (`route.conversation_id`, not native session ID) after closing views, finishing/cancelling tasks, and clearing queues/notices/takeovers:

```sh
npm run history -- <conversation-id>
npm run history -- <conversation-id> --archive <confirmation>
```

The CLI archive moves the original records out of the active store. Use [sidebar history](#collaboration-history) for reversible archiving and trash. The first command previews paths, timestamps, turn/private counts, and a confirmation token without printing Q&A. The second moves raw turns, tool payloads, and readable copies into hidden archive directories (still on disk, no longer active or resumable). For permanent deletion, back up first and replace `--archive` with `--delete`. Cleanup re-verifies under lock, rejects stale previews, broken chains, unknown files, or symlinks, preserves minimal ID indexes for deduplication, and never deletes native CLI history or external copies.

## Viewing Conversations and Records

Tool arguments contain the delegated prompt and tool results contain the reply—do not call `get_task` a second time solely to re-display the same text.

### Choosing a Display Mode

New tasks use explicit `view` first, then recipient setting, global `default`, or background (`false`). Continuations inherit the prior turn's mode when `view` is omitted.

Configure user defaults in `~/.config/ai-collab-mcp/view-defaults.json`. Keys under `providers` match the **recipient platform** (`codex`, `claude`, `antigravity`, `dsh`). For example, to default tasks sent from Antigravity to Codex to inline cards while keeping others in the background:

```json
{
  "default": false,
  "providers": {
    "codex": "inline"
  }
}
```

Values may be `true`, `false`, `"inline"`, or `"native"`. Reload MCP once after upgrading; edits take effect on new tasks without restart. Inspect active defaults via `get_collaboration_guidance({"topic":"delivery"})` (`delivery.default_views`).

| Value | New Task | Continuation |
| --- | --- | --- |
| Omitted | Uses recipient / global default | Inherits previous mode (closed web pages do not auto-reopen) |
| `false` | Background | Switches to background (open web pages still update) |
| `true` | Local read-only dashboard | Reuses dashboard |
| `"inline"` | Attach inline card | Prefer reusing visible syncing card; call `show_collaboration` if paused/absent |
| `"native"` | Recipient native UI | Continues in native session (window reuse depends on adapter) |

Query `get_collaboration_guidance({"topic":"permissions","recipient":"…"})` for `capabilities.native_view`; unsupported combinations fail before task creation. Display errors never retry tasks.

### Inline Collaboration Cards

#### Attaching and Display

For live updates, start without waiting for completion. Follow the returned display mode, attach with [show_collaboration](#show_collaboration), then wait with `get_task`. If the start call already waited for completion, the card opens on the recorded result.

Open the gear on a live card or in the **Collaboration history** sidebar. History offers **Display** and **Model defaults** before you select a conversation. Esc or × closes settings. Display preferences stay local to the client when it allows `localStorage`. [Model defaults](#context-and-permissions) are stored separately by the MCP server. Opening settings makes no model request.

- **Appearance** defaults to **Follow client**. If client colors are missing or hard to read, the view uses light or dark grayscale until a usable pair arrives. Manual choices, including **Grayscale**, take precedence. White, Mist, Slate and Black stay fixed. Moss, Blue, Amber and Iris adapt to light and dark mode.
- **Reading → Expand prompts by default** starts off. Changing it updates loaded public prompts and future turns. A prompt you collapse manually stays collapsed during live updates. Open **Request details** for the full text of a long prompt. Private content stays hidden.
- **Reading → Fold replies** defaults to 8,192 characters. Choose 4,096, 8,192, 16,384, 32,768 or **Never**. **Show more** expands just that reply and keeps following new text. The percentage measures the visible share of text generated so far. This local setting also applies in history and leaves prompt expansion and model output limits unchanged.
- **Reading → Text size** uses the client's `--font-text-md-size` (14 px fallback). Choose 12, 14, 16 or 18 px to override it without resizing the controls. Body and code use the client's sans-serif and monospace fonts when available.
- **Reading → Reduce motion** follows the system. Choose **Always** to skip animations and smooth scrolling in this view.

The card reads `--color-background-primary` and `--color-text-primary` from MCP Apps. It combines translucent text with an opaque background, checks the client's light or dark mode when supplied and keeps secondary text contrast at or above 4.5∶1. Grayscale follows the client mode or, if unavailable, the system.

The transcript scrolls within a fixed 320 px pane, loading the latest turn plus up to 4 prior turns (paging 4 turns at a time, retaining up to 16 turns mounted, with **Jump to latest**). Long answers expand on demand with loaded-ratio indicators. Auto-follow smoothly tracks the bottom only when near the end and yields to wheel, touch, or keyboard input (instant when reduced motion is enabled).

Expand **Request details**, **Tools**, **File activity**, **Usage**, or **Runtime** per turn. Inline tasks follow the web viewer's capture and redaction rules. Open a tool to load saved arguments and outputs. Summaries are generated locally without model calls. A count of zero means no tool events were received. Private turn details stay hidden.

The card formats incoming Markdown from Antigravity ACP (`agent_message_chunk`), headless agy (`agent_response.text_delta`) and Codex App Server (`item/agentMessage/delta`). Updates are batched roughly every half second. The provider’s final reply replaces the draft. `codex exec` shows only the final reply.

Cards and replay support Markdown (headings, lists, task lists, tables, blockquotes, code blocks, footnotes; expanding long replies re-renders accumulated text cleanly; code blocks have no syntax highlighting; progress/errors stay plain text) with local **LaTeX math typesetting** via bundled Temml (`$…$`, `\(…\)`, `$$…$$`, `\[…\]`, common math environments, and `math` fences—scaling at 1.21× body font size using local Latin Modern Math + bundled character subset; code stays literal and unparseable math stays raw).

Clickable `http`/`https` links use `ui/open-link` only when the host supports it **and** the full reply is loaded; partial pages and unsupported hosts show non-clickable links. Images stay as placeholders without network requests. Footnotes scroll within the card.

#### File References

Inline cards, replay and the local web viewer show compact locations such as `Icon.cpp:324`. Click to inspect or copy the path and starting line and column. If clipboard access is unavailable, select the text manually. Markdown links can use `file:///`, absolute or project-relative paths, and VS Code or Cursor file URIs. Positions include `#L10-L15`, `#L10C3` and `:10:3`. Code examples stay literal. Formatting references requires no filesystem access.

**Optional VS Code navigation.** On a trusted local MCP server, set `AI_COLLAB_VSCODE_ROOT` to the absolute project directory and ensure `code` is on the server's `PATH`. Reload the server and reopen the card. Unset the variable and reload to disable the tool. The standalone viewer always offers only the location.

In a client that supports sidebar replay, click a file in a completed public answer and choose **Open in VS Code**. The server checks the card binding and the citation in that turn. The working directory must be inside the allowed root. The file must exist and resolve inside the working directory. A range opens at the first line. Private turns are excluded.

Enabling the tool authorizes clients connected to that server to request file opens. Card keys and app-only visibility cannot authenticate a person. Keep this disabled on shared or untrusted clients.

#### Pause and Resume

Each live card is bound to one conversation by a per-process key. The top-right control counts down from 35 seconds once the turn ends and approvals, queues and deliveries are clear. At expiry, sync pauses when the outstanding wait returns. Click the circular arrow to refresh or resume. Pausing or closing a card leaves tasks and queues intact.

Click the countdown, drag the thumb right or use **Display → Keep syncing** to lock the card on. Click the lock or drag back to restore the idle timeout. The switch also accepts the left and right arrow keys. This setting applies to the current card. Recognized panels, picture-in-picture views and connected Antigravity side panes default to staying in sync. Other cards start with the idle timeout.

Each visible card keeps at most one outstanding wait. File changes wake it immediately. The normal timeout is 12 seconds, extended to 20 seconds for an idle card with **Keep syncing** and a local file watcher. When the document is hidden, the current wait can finish but no new wait starts. Returning refreshes the card. Sync never calls a model.

If an earlier card paused, scrolled out of view, or was evicted, call `show_collaboration` once with the new `task_id` returned by `continue_task` to attach the session at the current message (`view_hint` notes when the prior turn ended ≥ 35 s ago). Reattaching never resends tasks or closes older cards. Each server retains up to 32 cards (evicting idle entries); restarting MCP requires reattaching with an existing `task_id`.

#### Card Interjections and Undo

Pass `initiator_model` on `show_collaboration` to override only the card's display label for that attachment. Otherwise the card uses the recorded name, then an available model hint on the current request, then “Initiator”. The recipient shows the CLI-reported model or the invoked model. Identical names include role labels.

Pick **To** (initiator, recipient, or both) and **Reply** (either side or sync-only) independently. Initiator messages submit via `ui/message`; silent initiator context uses `ui/update-model-context` (keeping the last 4 notes). Unsupported combinations are disabled. Delivery statuses display per side without auto-retrying on partial failure. Silent recipient notices store one note attached to the next public request. Because local records under the same OS account are shared, use the dedicated user entry for confidential messages.

**Who responds.** When **To** is **Both**, only the model selected under **Reply** is asked to answer. If the recipient answers, the host receives context for a later exchange with the initiator. Submission does not confirm that the initiator has read the note or wake it to supervise the turn. If the initiator answers, the recipient gets the note with its next public request. While the recipient is running, the note is queued and saved only if that turn succeeds. **Sync only** asks neither side to reply.

**Stop turn.** On a live card with input enabled, click **Stop turn** at the top right to immediately request cancellation of the recipient’s current public turn. The card shows **Stopping** until the outcome arrives. A stopped turn cannot launch its queued follow-up. Completed actions and messages already delivered remain in effect. If the turn finishes first, its actual result stands and the click cannot stop a later turn. Read-only cards, sidebar history and private turns have no stop control. If you have taken control in the dedicated user entry, stop the turn there.

**5-second undo window**: Both writable cards and the user interaction composer hold sends locally for 5 seconds (`Ctrl/Cmd+Enter` to start, `Esc` to undo and keep the draft, or **Send now** to skip). Editing, switching targets, or turn changes cancel the countdown; reloading/closing drops unsent drafts. New independent sessions in the user entry share the same window; control commands and model-initiated turns do not.

**In-turn corrections (steering)**: When a writable card asks the recipient to reply (or user entry sends a targeted follow-up) during an active public Codex App Server turn, the UI offers **Steer current turn**, re-verifying control, policy, and turn ID before calling [`turn/steer`](https://learn.chatgpt.com/docs/app-server#steer-an-active-turn) under current permissions (≤ 4,000 chars, max 16 per turn). Acceptance shares the active turn's answer and may increase reasoning usage; failures or stale turns never auto-retry or convert into a next turn. Sync-only, initiator-reply, and private turns never steer.

**Next turn.** Asking the recipient to reply after a turn ends starts a new turn using its quota. Expand **Next turn permissions** to inspect workspace access, context mode, tools (highlighting changes when per-turn overrides expire), and shell domains. Use the controls to [request changes](#permission-changes-and-live-approval). If the underlying permissions widened since preview, refresh before sending.

- **Queued**: When steering is unavailable, each card can queue one message while a turn runs. The next turn starts only after the current turn succeeds and permissions and session state pass a fresh check. Click **Withdraw message** to cancel; closing the card keeps the queue while restarting MCP drops undelivered queues.
- **Saved**: Silent recipient notices persist locally and can be withdrawn (**Withdraw note**) from any writable card on that session until attached to the next public request.
- **Attached**: Once sent with the next public turn (visible in **Runtime**), notices can no longer be withdrawn. Withdrawing recipient items never retracts content already submitted to the initiator.

Cards run with standard continuation permissions (`source: "card"`) and never grant operator/private-turn rights.

<a id="sidebar-collaboration-replay"></a>

### Collaboration history

Choose a recent public session or enter a full conversation or task ID. The reader opens on the latest turn. Load earlier turns, expand long replies and inspect tools on demand. Opening history makes no model calls and adds nothing to the chat.

| Client | Entry & Scope |
| --- | --- |
| Codex Desktop | **More → Collaboration history** (if not pinned in the left sidebar). Shows local collaborations across all platforms. The native [sidebar thread group](#codex-native-collaboration) shows qualifying Codex threads only. |
| Antigravity App | [Plugins → Collaboration history](antigravity-replay.md) opens the same view. |
| Hosts without global entrypoints | Antigravity can offer a [side pane](antigravity-replay.md) independently. Other options include inline cards and the [Single-Page Viewer](#single-page-viewer). CLIs have no sidebar. |

- **Cross-client replay**: Any two servers sharing the same state dir, conversations dir, and [history scope](#history-scopes-and-per-conversation-cleanup) see public collaborations initiated from either side (including background tasks). Regular non-MCP chats are never imported.
- **Navigation** keeps the search field and its draft visible across Recent, Projects, Archived and Trash. Opening a conversation keeps the list in place. The sidebar gear opens [display settings](#inline-collaboration-cards).
- **Refresh**: Use **Refresh list** for the catalog and the top-right refresh button to jump to the latest turn; switching tabs never auto-polls. Use [Inline Collaboration Cards](#inline-collaboration-cards) for live tracking.
- **Private turns**: Private turns appear only as placeholders with no body or details; if the tail turn is private, replay temporarily refuses to open the thread. View private turns in the [User Interaction Entry](#user-interaction-entry).
- **Missing entries**: Each page checks up to 20 root turns. Use **Load more** for older records or enter a full ID if the index is missing. Reload MCP and reopen the page after upgrades.

#### Organize local history

- **Projects** groups recent conversations by their original working directory. Two directories with the same name stay separate. Choose **New project**, then drag a conversation to the group, including a collapsed one. Alternatively use **··· → Move to project**. Select **Group by workspace** to reset a move. Removing a custom group returns its conversations to their workspaces. No files, permissions or native threads move.
- **Find a conversation.** Type a title, project, model or conversation ID. The star filters favorites. Search, counts, groups and favorites cover loaded pages. Load more to include older conversations, or press Enter with a complete conversation or task ID to open it directly. A narrow panel shows one view at a time. Use **History** to return to the list.
- **Conversation actions.** The **···** menu lets you mark a favorite, reset the history title by clearing it, or copy the conversation ID. **Location and paths** shows the latest public task ID when available, the working directory, and relative and absolute paths to the readable `README.md` if present. The relative path starts at the conversations directory. If clipboard access is blocked, copy the selected text manually. Labels and favorites follow the local history through archive, trash and restore.

Open **···** on a conversation in the sidebar. Changes apply to both clients in the same history scope. Refresh an already open page to see changes from the other client. This view cannot send messages or edit turns.

- **Archive** moves a conversation from Recent to Archived. **Unarchive** brings it back. You can still open it by ID and resume it through the original channel. Archiving saves no disk space.
- **Move to trash** asks once before moving all local turns, including private turns, tool results and readable copies. Wait for active turns to finish, resolve pending messages and release any takeover first. In **Trash**, choose **Restore to recent** to recover the original IDs and links. The conversation cannot be opened or resumed while in Trash.
- **Delete permanently** removes one conversation from the MCP trash. **Empty trash** removes the conversations in the preview, including those on other pages. Each requires a fresh confirmation. The preview shows the turn count, private turn count when present, and estimated file size. Actual disk space reclaimed varies. Trash has no expiry and is separate from the operating system trash.
- History controls never remove native sessions, ACP profiles, host chats, external exports or backups. Minimal ID reservations remain. Use a trusted client that keeps app metadata separate from model input.

<p align="center">
  <img src="assets/restore-history.en.gif" width="860" alt="A sample review is moved to Trash. The user chooses Restore to recent and reopens the same review in Recent.">
  <br>
  <em>In Trash, open the conversation’s ··· menu and choose Restore to recent. Reopen the original review in Recent.</em>
</p>

### Single-Page Viewer

- **Single conversation**: `get_task({"task_id":"…","view":"conversation"})` returns a read-only link scoped strictly to that thread (`view_reused` when already open) without adding it to the dashboard. This choice applies only to `get_task` and leaves launch defaults unchanged. To keep a task off the dashboard from the start, launch with `view: false`. The link remains scoped to that conversation even if it later joins the dashboard.
- **Dashboard**: `view: true` reuses one shared read-only page per state dir (`127.0.0.1` only, SSE updates on local file changes, exits ~90 s after last disconnect). Open only returned `view_url` values (`view_pending` / `view_reused` mean already opening/connected). Display failures return `view_error` while keeping `task_id`. Reopen the view with this ID instead of starting another task.
- **Open a dashboard** by launching without waiting, opening `view_url`, then waiting once via `get_task`. A launch that waits can return the URL only when the call finishes. For an existing task, `get_task({"task_id":"…","view":true})` returns status and display details immediately by default. Request the reply explicitly if needed.
- On `agy` 1.6.3, `--server`, `--hub`, and background `stream-json` cannot combine; this viewer runs independently without spawning a second `agy` instance.

### Collaboration View and File Activity

Open returned local URLs in a browser on the same machine if your host lacks an embedded pane (do not forward URLs—they include local read tokens). Each thread loads up to 8 recent turns first (paging backward on demand; skipping unchanged replay on brief auto-reconnect; zero CLI launches or model callbacks).

- **Request details**: Original prompt, bridge framing, explicit context, actual CLI input, and launch args (captures bridge input only—not internal provider prompts or private reasoning).
- **Tools**: Merges start/end events by call ID; `view: true` at start records args and available payloads (inherited on resume; max 128 calls/turn, 16,384 code units per payload, 262,144 total; common secrets partially redacted). Opening the page later cannot recover details that were never saved.
- **File activity**: Explicit paths, actions, and statuses from saved file-tool events (max 128/turn; never opens listed paths or infers reads from replies).
- **Usage** and **Runtime**: Raw CLI token reports, cwd, permissions, model report, session ID, timing, plus **Raw reply** and the copy button for Markdown source.
- **Typography**: Supports CJK/English Markdown, tables, checklists, footnotes, syntax highlighting, and local MathML (Temml) with raw HTML treated as text and remote images shown as links only. Top-right **Aa** adjusts font sizes or follows `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) without changing Codex. The viewer follows fonts and `desktop` settings `sansFontSize` and `codeFontSize`, defaulting to 14 and 12 px. Manual overrides are stored locally for that page origin.

### App-Only Tools

These tools serve MCP Apps and the host. A model requests an inline card through [show_collaboration](#show_collaboration). It should never call the tools below directly.

| Surface | Tools | Availability |
| --- | --- | --- |
| Inline card | `inline_event` reads updates and details. `inline_message` sends or withdraws an interjection. | Registered with the card. Hosts may hide these tools. |
| Sidebar history | `replay_collaboration` opens the global view. `replay_event` reads records, locations and model defaults. `replay_manage` saves model defaults and handles projects, labels, archive and trash. | Global view in Codex and Antigravity. The pane also uses the two history controls. |
| Side pane | `pane_collaboration` opens the picker. `pane_connection` connects or disconnects one live card. | Antigravity with `aux_pane`. |
| File references | `open_file_reference` opens a cited location in the editor on a user click. | Requires sidebar support and an explicit `AI_COLLAB_VSCODE_ROOT` setting. |

## User Interaction Entry

Launch manually from the project directory with the same state dir, model policy, CLI, and login environment as MCP (rebuild and update all shared processes before first use):

```sh
npm run interact -- <task-id> [other-task-ids ...]
```

Pass 1–8 existing task IDs separated by spaces. Each ID grants access to its thread's history and subsequent turns. Open the printed local URL and switch threads in the header, verifying recipient, model, ID prefix, round, and permissions. **Never share this URL with AI agents or others**—it carries operator credentials (regular `view_url` links cannot escalate). Access relies on holding the URL and does not isolate other processes under the same OS user.

| Action | Delivery & Impact |
| --- | --- |
| Targeted follow-up | Reuses session, model, and permissions. Steers active public turns where [in-turn steering](#card-interjections-and-undo) is supported; otherwise starts a new turn once idle. |
| Queue for next turn | While busy, drafts stay local. Explicitly queue or withdraw one item per thread. Only successful completion triggers target, permission and policy checks. Failures, timeouts, cancellations, changed turns and full capacity stop delivery without retries. |
| Public notice | Select stopped threads manually (≤ 1 pending notice per thread, ≤ 4,000 chars, withdrawable). Attached to the next public turn with `route.notice.reply_required: false`; saving spawns no CLI. Clear pending notices before private turns or compaction. |
| Private turn | Runs a background follow-up in the native session while hiding body, tool details, and errors from shared pages, MCP, and exports (readable only in user entry). Blocks normal resumes and compaction until control is released. |
| Take over / Release control | Reserves subsequent actions while active generation finishes; blocks other entrypoints from resuming, compacting, or cancelling (use **Stop generation** to cancel). Withdraw pending sends before switching control. Takeover persists across process exit until explicitly released. |

**Private-turn scope**: Native CLI history, local task files, and other authorized user-entry windows still contain the turn, and subsequent public turns in the same native session may reference it. Do not use private turns on a shared session when strict isolation is required.

Closing the page never cancels tasks. The process exits ~90 s after the last disconnect (queues may still fire during that window—withdraw first if unwanted). Press `Ctrl+C` in the terminal to stop and invalidate the URL immediately. Unsent queues disappear on exit. Saved public notices persist. Reconnecting only replays history.

### Sessions and Independent Requests

Click **Session** in the user-entry composer to view recent usage reports (never add reports across differing scopes) and manage sessions (up to 8 per window):

| Action | History & Permissions | Call Impact |
| --- | --- | --- |
| Continue original | Close panel and use Targeted follow-up on the native ID (`single-use` excluded) | Starts a new turn on explicit send |
| Compact context | Shown only when the adapter supports manual compaction on the current context | Runs only after confirmation; may spend quota; awaits native completion event |
| New session | Keeps platform and `cwd`; choose an allowed model, defaulting to read-only with no extra tools (never wider than original) | 5-second undo / Send now from round 1; no prior history, drafts, or queues carry over |

New sessions use a separate composer and identify the user as sender. Choose a model to load its effort options. Omit effort to let the CLI decide. New sessions use `clean` context and can still read workspace files. A new session created from a `single-use` session must also use `single-use`. The server rechecks model policy at launch. If confirmation is missing, check task history before resending.

## State, Concurrency, and Recovery

Each task runs in an independent background worker that survives client disconnects. Clients sharing a state directory share tasks and concurrency limits without daemons or databases. Source installs default to `.state/` and `conversations/` inside the repo; portable bundles default to `~/.local/state/ai-collab-mcp` and its `conversations/` subdirectory (both overridable via `AI_COLLAB_STATE_DIR`). See [Upgrade, Rollback, and Disable](portable.md#upgrade-rollback-and-disable) before switching. For shared state across source checkouts, use the same absolute state path, policy and concurrency settings in all clients.

Under lock, `.state/.closed-v1` indexes finished task IDs and timestamps (auto-rebuilt if missing) so scheduling inspects only active entries and list queries load the 20 newest turns on demand (reporting corrupt count + up to 5 IDs; indeterminate records block new launches to prevent missed write conflicts). Workers write progress at most once per second on changes and immediately on terminal states, capping single events at 8 MiB and total stdout+stderr at 64 MiB. Crashed workers are marked `failed` on next read without auto-retry; hard-killing a worker may leave a CLI child process that should be checked in OS process lists.

| Env Variable | Default | Purpose |
| --- | --- | --- |
| `AI_COLLAB_HISTORY_SCOPE` | Unset | Host-selected [history scope](#history-scopes-and-per-conversation-cleanup) |
| `AI_COLLAB_STATE_DIR` | `.state/` (source) or `~/.local/state/ai-collab-mcp` (portable) | Shared local state directory |
| `AI_COLLAB_CONVERSATIONS_DIR` | `conversations/` (source) or `<stateDir>/conversations/` (portable/custom state) | Human-readable Markdown export directory |
| `AI_COLLAB_MODEL_POLICY_FILE` | `~/.config/ai-collab-mcp/model-policy.json` | Absolute path to user-managed model allowlist & limits |
| `AI_COLLAB_LOCALE` | `auto` | [Interface language](#interface-language) for this server. Use `en` or `zh-CN` to override automatic selection. |
| `AI_COLLAB_VIEW_DEFAULTS_FILE` | `~/.config/ai-collab-mcp/view-defaults.json` | Optional absolute path to the display defaults file |
| `AI_COLLAB_INLINE_RESULT_CHARS` | `8000` | Threshold for inline full reply vs. section index (does not cap generation) |
| `AI_COLLAB_MAX_CONCURRENT` | `2` | Max concurrent active tasks (1–8) |
| `AI_COLLAB_CODEX_BIN` | `codex` | Path to Codex CLI |
| `AI_COLLAB_CLAUDE_BIN` | `claude` | Path to Claude Code CLI |
| `AI_COLLAB_AGY_BIN` | `agy` | Path to Antigravity CLI |
| `AI_COLLAB_DSH_BIN` | `dsh` | Path to DeepSeek Harness CLI |
| `AI_COLLAB_DSH_ENV_PASS` | Empty | Extra comma-separated env var names forwarded to DSH |
| `AI_COLLAB_VSCODE_ROOT` | Unset | [Allowed project directory for file navigation](#file-references) |
| `AI_COLLAB_CODEX_ENV_PASS` | Empty | Extra comma-separated env var names forwarded to Codex |
| `AI_COLLAB_CLAUDE_ENV_PASS` | Empty | Extra comma-separated env var names forwarded to Claude |
| `AI_COLLAB_AGY_ENV_PASS` | Empty | Extra comma-separated env var names forwarded to Antigravity |

### CLI Environment and Diagnostics

Launches, continuations, native controls, and model/effort probes filter subprocess environments per platform, preserving system paths, home, locale, standard proxy/CA vars, `CODEX_HOME` (Codex), `CLAUDE_CONFIG_DIR` (Claude), `AGY_CONFIG_DIR` (Antigravity), platform auth vars, and Claude Bedrock/Vertex/Foundry vars when enabled. See [src/cli-environment.ts](../src/cli-environment.ts) for the complete allowlist.

For custom gateways, proxies, or login helpers, list extra variable **names** (never secrets) in `*_ENV_PASS` (e.g. `AI_COLLAB_CODEX_ENV_PASS=MY_GATEWAY_KEY,MY_GATEWAY_URL`) and reload MCP. Wildcards, task arguments, and internal `AI_COLLAB_*` names are rejected. Forwarded variables may be inherited by child processes spawned by the CLI; filtering does not restrict native config files, credential files, or hooks read directly by the CLI.

Error diagnostics and tool records redact common credential fields, Bearer tokens, URLs with embedded auth, and known key patterns. CLI stderr keeps up to the first 12,000 UTF-16 code units, retaining the last 6,000 after redaction. Normal prompts, context, and successful answers remain verbatim—review before sharing.

## References

- [Claude SDK native manual compaction](https://code.claude.com/docs/en/agent-sdk/skills#compact-history-with-compact)
- [Codex native thread compaction](https://learn.chatgpt.com/docs/app-server#trigger-thread-compaction)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [esbuild bundling options](https://esbuild.github.io/api/#bundling)
- [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Claude Code programmatic usage](https://code.claude.com/docs/en/headless)
- [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference)
- [Claude usage and cumulative tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking)
- [Claude SDK usage changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)
- [Codex CLI usage event processor](https://github.com/openai/codex/blob/main/codex-rs/exec/src/event_processor_with_jsonl_output.rs)

Implementation uses the official SDK and CLIs; task coordination, context policies, and directory write-conflict checks are custom to this project.
