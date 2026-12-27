# Interactive Collaboration Client Plan

**English** | [简体中文](zh-CN/interactive-collaboration-plan.md)

**Current status**: Phases P0–P5 are all merged on `main`. The current Beta includes inline MCP Apps cards, Codex App Server integration, and cross-client sidebar replay. See [Tool Reference](reference.md) for current usage and [Changelog](../CHANGELOG.md) for upgrade notes.

**Development history**: P0–P5 merged at `47e42ac`. References below to `43c0350` denote an internal commit recorded during earlier experiments that is not present in public history. See [Git Workflow](development.md#git-workflow) for delivery conventions.

## Post-P5 Integrations & Verification

- **Chat cards**: [Inline collaboration cards](reference.md#inline-collaboration-cards) support multi-turn sync, history paging, Markdown, on-demand details, and resume after idle pause, with shared display settings for cards and history. Colors and text size follow the client by default, and motion follows the system. Message editors provide a 5-second undo window before sending. Live cards with input enabled can [stop the current public turn](reference.md#card-interjections-and-undo) immediately and show which model is asked to reply.
- **Live approvals.** New supported sessions default to [manual review](reference.md#native-approval-modes). Existing sessions keep their transport and approval mode. Test both a pending request and a turn that needs no confirmation.
- **Native sessions**: [Codex App Server](reference.md#codex-native-collaboration) creates resumable native threads and attempts to title and group them in the desktop sidebar. Active public turns supporting [in-turn corrections](reference.md#card-interjections-and-undo) steer by thread and turn ID. Other paths stay scoped to their own verified capabilities—live results on one client never imply support on another.
- **Standalone replay**: [Collaboration history](reference.md#collaboration-history) shares archive, trash, recovery and math rendering across Codex Desktop and Antigravity App using client-specific entrypoints without auto-tracking live generation.
- **Project and pane checks.** A simulated host and local test records cover project grouping, drag and drop, narrow navigation and explicit live connection. Verify the Antigravity menu, tab reuse and approvals in the desktop app after updating the runtime.

**Verification summary**

- **Merged snapshot**: The tree at `c652dda` passed 170 automated tests. Simulated sessions verified card layout and prompt expansion at 315 px and 715 px widths.
- **Component live checks**: With an isolated App Server session, a test thread appeared in the Codex Desktop sidebar and updated on follow-up turns. Opening history from **More** in Codex logged resource reads and `replay_event` calls. The Antigravity preview opened the history page and displayed details for a saved conversation.
- **Sidebar integration**: Verified local MCP entrypoint discovery, page loads, cross-direction collaboration replay, and private-turn isolation using Codex Desktop's bundled App Server and isolated data. Codex Desktop confirmed history and math rendering. 171 local regressions passed before adding the font subset, followed by targeted checks on font-size inheritance, math typesetting, list styling, and narrow-viewport scrolling.
- **Overhead comparison**: Using Codex Desktop's bundled App Server 0.180.0-alpha.5.1 with local mock responses and tool search off, tool declarations sent to the model stayed identical before and after the update: 7 tools, 11,408 bytes of compact UTF-8 JSON. Bundling the math engine and font subset grew the inline card resource from ~180 KiB to 499 KiB and the replay page to ~504 KiB; neither HTML resource enters model requests. Real billing was not measured.
- **Still to verify**: Confirm Codex sidebar entrypoint pinning behavior and rendered math glyphs across both desktop clients. In a live desktop setup, send an in-turn correction from a card, verify the message and answer inside the same native thread, and confirm the record in Collaboration Replay.

The sections below preserve each phase's original design and verification scope; earlier tool counts, unintegrated items, and timings reflect their respective experiments.

## Product Goals

Let users watch multi-party discussions, inject targeted corrections to one or all participants, or step into a dedicated takeover session—while keeping pure-MCP usage intact for existing clients. Inline cards, sidebars, and standalone pages share the same local session data and render according to host capability. Roles are not pinned to platforms; CLIs, runtime protocols, and desktop hosts are verified independently.

The first end-to-end milestone is seeing a recipient review materials, sending it a single targeted correction with real delivery status, and receiving the corresponding reply in the original session—then expanding to multi-recipient messaging, multi-session management, and full operator controls.

## Messaging & Control Boundaries

- **Identity**: Distinguish direct user input, AI turns, and system events. Sender is determined by trusted entrypoints—never inferred from prompt wording ("the user says"), model-supplied roles, or editable labels. When a platform has only a single input role, the bridge still provides clear source framing and states the scope of identity assurance.
- **Targeting**: Display session, sender, recipient, and delivery method before sending. Separate visibility scope from who should reply. Single-party views can keep the active target; ambiguous multi-party targets never auto-broadcast. Distinguish two sessions using the same platform and model.
- **Private turns**: Deliver only to the chosen target. Warn about disclosure risks if that recipient later shares the same native context with a group. Require an isolated context for strict confidentiality, rejecting private mode when unavailable. Independent reviews still follow [Information Division by Role](collaboration-workflow.md#information-division-by-role).
- **Delivery**: Distinguish local queue, platform receipt, target turn assignment, and turn completion. Display only evidenced states; verify before acting on timeouts or ambiguous ownership. Reconnects never resend, never match replies merely by "latest message", and never show queued items as already delivered.
- **Takeover**: Separate pausing forwarding, stopping generation, and taking over subsequent input. Handle in-flight turns, pending messages, and control ownership cleanly during handoff. Pause automatic initiator sends until control is released. Closing a view never cancels a task.
- **Authorization**: Viewing never grants write rights. Validate identity, target, and permissions independently for user input, model calls, and control actions. Recheck permissions right before releasing queued sends in case policy changed in the interim. Existing read-only links must never gain write powers on upgrade.

## P0 · Native Capability & Cost Verification

Gather evidence from platform manifests, adapters, and tests first; probe native protocols or run small experiments only for gaps. Cover at least two distinct transport mechanisms plus one incomplete counterexample rather than generalizing from two platforms to all.

| Experiment | Focus | Pass Criteria |
| --- | --- | --- |
| Session addressing | Distinguishing initiator, recipient, and external sessions | Verify ID mapping across two same-model sessions; determine attach, in-place resume, or new-session limits |
| Message delivery | Operations valid while idle, generating, or awaiting approval | Record native events distinguishing live steer, queue, next-turn resume, cancel, and unsupported |
| Result attribution | Linking replies after interjections, cancel, or disconnect | Interleave two messages and check receipts, turn numbers, terminal states, full long answers, and actual call counts |
| Foreground surfaces | Inline support, mount timing, user input channels | Verify before/after tool completion, read-only pages, reconnects, and headless clients; distinguish view vs. write |
| Info & cost | Available events, data reliability, display overhead | Compare processes, calls, payload bytes, and latency across background, single-view, and multi-view; leave unknown items blank |

Use mock CLIs and temp state dirs first; live checks stay within user-authorized scope. Mark missing live evidence as unverified rather than substituting mock passes.

### Initial Conclusions & Sequencing

**Start with targeted corrections defaulting to explicit next-turn delivery.** Bind the recipient session and expected turn, displaying origin, target, and delivery state. Hold drafts while busy; on explicit queue, recheck target, turn, and model policy before sending and halt if anything changed. Open in-turn steering only for connections that can address the active turn with native receipts and control ownership—never silently open a new session, cancel/rerun, or retry.

Build on the existing single-page viewer first. Separate authorization and scope for new write entrypoints while keeping old read-only links read-only. Never infer user identity from chat text, self-reported roles, or tool calls, and keep confidential turns out of shared streams.

### Capability Matrix

Recorded 2026-12-25 on macOS 15.8.2 arm64, Node.js 25.1.0, source `43c0350`. Project tests used temp policies and mock CLIs; protocol experiments used local native binaries, isolated directories, and loopback mock responses without live models.

| Surface | Observed Behavior | Design Constraint |
| --- | --- | --- |
| [Existing MCP](../src/manager.ts) & [worker](../src/worker.ts) | Normal tasks write stdin once and close. Active turns reject `continue_task`. Two interleaved same-model sessions resumed accurately after disconnect; already-continued parents rejected duplicate continuations | Keep explicit follow-ups. Two starts, two resumes, and one cancel spawned 5 mock CLIs; two rejected calls spawned 0 |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server) 0.172.0 | `turn/steer` with `threadId + expectedTurnId` returned the same `turnId` and echoed `clientUserMessageId` in `userMessage.clientId`. Wrong turn, wrong thread, and finished turn all failed | Viable for live steering pilot. Two inputs produced one completion event and **two local inference requests**. Receipts confirm acceptance only—not separate turn answers |
| Same Codex version, approvals & external sessions | Steer accepted while awaiting command approval without auto-approving; `turn/interrupt` ended `interrupted`. A second process on the same temp home failed to steer or resume (`already has an active writer`) until the original exited | Approvals and interjections have separate states. Session ID alone cannot take over another live process; standalone resume does not prove desktop control |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.332, bidirectional `stream-json` | Holding stdin open while blocking the first mock reply and writing a second message with `--replay-user-messages` produced first echo/result then second echo/result (two requests, same session) | Sample supports sequential processing, not proven mid-turn rewriting or approval-time steering; existing adapter closes stdin |
| [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/) 1.6.3 | Protocol 1 advertised `list`, `load`, `resume`, `fork` and `close`. A live card test verified that an external file read timed out without approval and that a separately approved sample returned the expected text. | Test native steering and resumption independently. Headless `agy --no-server` treats each stream-json input line as a new turn. |
| [Local Viewer](../src/viewer.ts) | Immediate return supplies a URL; connected pages see new questions before wait finishes and answers on completion. Reconnect replays selected threads; subscribers share updates. POST to events returns 404 | Deliver URLs promptly on first view. No write channel or per-subscriber private isolation; six core tools work with viewer disabled |
| [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) with same Codex App Server | None of the six original tools declared UI. A test tool's `resourceUri` was discoverable, carried on start/finish events, and readable; calling a mock read-only tool succeeded without extra inference | Protocol transports UI resources; desktop mount timing, user input origin, and sidebar controls required live verification before enabling writes |

### Display Cost Baseline

Same build; each run executed 1 controlled start, 5 equal-length short tasks, and 1 100k-char task with mock Antigravity across 0, 1, and 2 local SSE subscribers. Bytes count UTF-8 MCP tool response text excluding JSON-RPC framing.

| Subscribers | Viewer Processes | Mock CLI Starts | Median Short Latency | Short Reply | Long Reply Index | SSE Data (5 Short Tasks) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 7 | 99 ms | 99 B | 3,582 B | 0 |
| 1 | 1 | 7 | 99 ms | 118 B | 3,601 B | 15,670 B |
| 2 | 1 | 7 | 101 ms | 118 B | 3,601 B | 15,670 B per subscriber |

- Every long reply returned an index first and reconstructed all 100,000 characters verbatim across 4 slices. Viewing, reconnecting, and slicing triggered zero extra CLI launches. Page reconnect replay was ~117 KB, motivating later bounded paging.
- Samples measure local short-task overhead only—not browser rendering, real tokens, billing, or cache hits.
- On macOS, overly long state + temp paths broke Unix socket creation until switched to a shorter private temp dir. Display failures must preserve `task_id` and never resend tasks.

### Re-verification & Open Items

First regression pass of 25 tests in an isolated build directory:

```sh
node --test --test-concurrency=1 test/mcp.test.mjs test/bundle.test.mjs test/sessions.test.mjs test/session-controls.test.mjs test/native-view.test.mjs test/antigravity.test.mjs
```

Protocol, interleaved-delivery, and cost figures above came from standalone experiments using isolated config/auth and loopback mocks; passing routine regressions does not re-run those experiments. ACP live steering, approvals, and cancellation still require user-authorized live verification.

## Implementation Phases & Acceptance

| Phase | Independently Verifiable Outcome | Edge Cases Covered |
| --- | --- | --- |
| P1 Message routing | Trusted origin, target session, visibility, reply requirement, and turn linking; legacy records stay readable | Spoofed user, same-name thread collision, cross-thread reads, duplicate delivery |
| P2 User intervention | Targeted next-turn corrections, then public notices, private turns, queueing, and takeover | Unsupported steer, disabled while waiting, takeover conflict, notice triggering unwanted reply |
| P3 Collaboration view | Messages, tools, actual bridge framing, and file activity; view reuse, lazy details, non-inline fallback | Reopen triggering duplicate call, full text re-entering model context, missing logs misreported as unread |
| P4 Independent sessions | Capability-gated history, model/effort, permissions, compaction, and usage with clear continuity notices | Policy bypass via model switch, silent permission widening, labeling new session as resumed |
| P5 Distribution & regression | Clean install, upgrade, and disable; pure-MCP compatibility across clients | Author machine paths, idle leftover processes, view cost scaling with full history |

### P1 Acceptance Record

- Built on local task chains with per-turn origin and task-ID-derived reply links ([Message Attribution](reference.md#message-attribution)); zero new message store, model calls, or background polling.
- 112 regressions passed covering same-name sessions, wrong targets, stale turns, spoofed origins, duplicate concurrent requests, legacy resumes, and native controls. Read-only links verified live push, reconnect, dashboard switching, and write rejection.
- Tool schemas grew from 10,202 → 10,655 bytes across the six tools; short reply remained 96 B, 100k index 3,582 B, full retrieval 100,000 chars, and 3 CLI launches across 2 starts + 1 resume. Initiator origin framing added 23 ASCII chars.

### P2 Acceptance Record

- User entry authorized per session while keeping old links read-only; added targeted next-turn input, queue/withdraw, public notices, private turns, and takeover. Active-turn steering was not yet enabled in P2.
- 117 mock regressions passed; WebKit checked 410 px light and 342 px dark layouts without real models.
- Tool schemas remained 10,655 B with identical short/index/launch counts; zero extra processes or polling when interaction is unused, adding one session-control file check on resume/cancel.

### P3 Acceptance Record

- Unified display logic across dashboard, single-session view, and user entry; lazy-loaded request details, tool payloads, and file activity while leaving unrecorded paths unknown.
- On an 18-turn offline sample (30k-char context per turn, 180k-char reply on turn 10), initial replay dropped from 1,267,665 B (P2) to 3,818 B for the first 8-turn page (P3), with 247 B on unchanged auto-reconnect (local SSE bytes only).
- 119 offline regressions passed plus 13 targeted tests and WebKit checks at 550 px light and 414 px dark. Verified 12 progress writes against inline storage for single-write materials and incremental tool payload appends.

### P4 Acceptance Record

- User entry exposes cwd, model/effort, permissions, native history state, and reported usage; manual compaction resumes the same session and awaits native confirmation; model/permission changes create a new session without carrying old history.
- Simulated model lists, dynamic efforts, and unsupported operations across all three CLIs; 124 offline regressions passed plus WebKit checks at 410 px and 355 px dark.

### P5 Acceptance Record

- Tested on macOS with Node.js 25.1.0 and temp home dirs across Codex, Claude Code, and Antigravity config snippets, non-ASCII/space paths, directory migration, disabling, and history export (126 regressions passed; desktop hosts and other OSes not live-tested).
- Migrated records from `43c0350` into the unpacked portable bundle: 100k-char reply matched verbatim, resume preserved native ID on round 2, user entry read both turns and policy, with 2 mock CLI launches and 10,655 B schemas.
- On a 135-turn legacy thread opened from round 1: initial traversal read 134 links, reopened with `.tail-v1` in 2 link reads, and recovered a 7-turn stale checkpoint in 9 reads.
- Viewer and user-entry processes exited ~90.015 s and ~90.012 s after last disconnect; zero viewer launched when viewing is disabled.

## Progress & Commits

- Plan minimal verifiable commit groups at each phase, landing protocol and tests before UI wiring.
- Compare answers, latency, payload sizes, and model calls at key milestones; pure viewing, switching, expanding, or reconnecting must trigger zero extra model calls.
- Update this page only when phase status, key decisions, or acceptance records change; move verified user-facing behavior to [Tool Reference](reference.md) without embedding full logs, real chats, or personal configs.
