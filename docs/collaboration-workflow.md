# Collaboration Workflow and Information Boundaries

**English** | [简体中文](zh-CN/collaboration-workflow.md)

The core boundary of this design is the division of information between roles: **the initiator consults relevant observations about itself and the target as needed to organize the collaboration, while the recipient receives by default only the current task and concrete execution instructions. Trait notes, confidence labels, and selection rationale are not forwarded wholesale with tasks.**

For each collaboration, clarify the goal, scope, and responsibilities first, then decide what information to share and when. Files are structured around these roles; access permissions are enforced separately.

This document defines the collaboration design. The final section summarizes what is currently implemented in code versus what remains an initiator judgment call.

## Choosing a Collaborator

Check whether the user already explicitly selected a platform and model in the current chat. Reuse a clear, still-applicable choice; if the user specified scope for a single task only, stay within it. When the choice is ambiguous, lists multiple candidates, or uses an example, ask only for the missing piece. If the user explicitly asks to use their current local default, read local config and verify policy first. Being newly released, installed, or allowed in policy never means the user chose that model. Continuations keep the original session and model; switching models starts a new task.

## Information Division by Role

The initiator organizes the handoff; the recipient completes its assigned work. Roles are symmetric and can swap—any platform acting as initiator on another turn may consult observations relevant to itself and the current target.

| Information | When the initiator reads it | What the recipient sees by default | When sharing may change |
| --- | --- | --- | --- |
| Current goal, requirements, and authorization | While planning, to verify active constraints | Goal, requirements, and authorization relevant to this task | Sync updates if goals or permissions change |
| Initiator's own traits and observations | When helpful to cover blind spots; keep source and confidence | Not forwarded by default | Share specific items if calibrating collaboration habits |
| Target's traits and observations | While structuring the task and framing; check applicability | Does not receive evaluations, labels, or raw observation logs by default | Share specific items when calibrating behavior or explaining framing |
| Selection rationale, private prep, and strategy | When weighing tradeoffs | Receives its responsibilities and essential task context, not full selection rationale | Paraphrase a rationale point only if it is necessary task context |
| Concrete arrangements derived from observations | Chosen and written during task prep | Relevant reminders, responsibilities, exploration scope, and output requirements | Adjust framing, focus, or collaboration structure based on live performance |
| Raw materials, sources, constraints, and evidence uncertainty | While understanding the task and selecting relevant portions | Raw materials, required sources, constraints, and evidence conditions sufficient to work | Supplement when specific gaps appear; never omit real requirements for "blind" review |
| First-party answers and arguments | Used as needed by the initiator | Withheld initially for independent second opinions; provided when reviewing an existing argument | Compare after independent judgment forms; re-evaluate when task goal changes |
| Decisions, rationale, and key history | While assessing current state and dependencies | Decisions, rationale, and history needed to execute or take over; distinguish settled vs. open | Supplement on handoff, dependency shifts, or disputed history |
| Returned results and key evidence | While receiving, comparing, integrating, or verifying | Feedback relevant to its own work; not the other party's full critique by default | Share relevant evidence and arguments when reconciling disagreements or revising |
| Full chats, logs, and unrelated history | Opened only for specific tracing, debugging, or verification | Not expanded by default | Share specific slices only when needed to complete the task |

The initiator only needs relevant observations and can skip extra lookups for simple tasks or when sufficient context is already known. Platform traits inform collaboration setup—they never override task evidence.

The initiator may tailor framing, focus points, or structure for the target, provided any added work is grounded in the current task. For instance, asking a reviewer to consider alternative explanations makes sense for a review task, whereas adding unrelated checklists solely because of a platform label does not.

Task prompts must be self-contained so the recipient can execute without reading private observations or prep notes. Keep confidence labels about model tendencies with the planner; include uncertainty about task materials alongside the relevant evidence.

## Before Starting: Define How to Collaborate

Determine the following from the current task and communicate it in plain language:

- **Goal**: Independent judgment, reviewing an existing argument, additional exploration, splitting work, or taking over? Goals can combine and evolve across turns.
- **Scope**: What exact question or artifact is in play? Which raw materials, requirements, versions, and prior decisions directly apply?
- **Responsibility & autonomy**: What should the recipient return, how far may it explore, can it edit files, and which decisions remain open? Necessary steps within scope should be completed proactively.
- **Intended use**: Reference, comparison, merging, editing, or direct handoff? Match verification rigor accordingly.

Clarify ambiguities that change outcomes or actions up front. For minor gaps, state assumptions and proceed, requesting specific missing material when needed.

"Initiator" and "recipient" describe the current handoff only—do not hard-code planning, coding, or reviewing roles to specific platforms.

## During Execution: Match Information to Goal and Stage

Common patterns (real tasks often combine them):

| Goal | Initial information for recipient | When to share follow-up context | What the initiator verifies |
| --- | --- | --- | --- |
| Independent second opinion | Original question, raw materials, real constraints, and evaluation criteria | After independent judgment forms, share first-party conclusions and arguments to compare | Fidelity to original requirements; whether differences stem from evidence, assumptions, or preference |
| Review existing work or argument | Artifact under review, supporting evidence, constraints, and necessary decision rationale | Supply background/history when doubts or gaps appear | Whether findings hold, severity, and alignment with goals |
| Additional exploration | Current problem, available resources, hard constraints, and optionally already-tried paths | Once candidate paths emerge, share evidence that shifts tradeoffs | Value, cost, applicability, and verification plan for new paths |
| Parallel division of labor | Overall goal, individual scopes, interface contracts, dependencies, and material versions | Exchange updates when interfaces change, shared materials move, or conflicts appear | Interface compatibility, absence of conflicting edits, requirement coverage |
| Handoff / takeover | Current state, settled decisions and rationale, remaining work, key materials, and test results | Consult raw records if specific gaps arise | Whether required state carried over and prior conclusions still match current state |

For ordinary discussions, ask directly while preserving explicit user constraints and format requests. Read-only file access and independent reviews do not imply offline execution. Keep default platform web tools unless the user requests otherwise—do not add unrequested web/offline rules or rigid report templates. When the user wants web tools off for a single turn only, pass `web: false` rather than rewriting session `capabilities`. The bridge itself adds scope framing, no-delegation rules, file permission summary, data-vs-instruction boundaries, and sender/reply metadata.

Withholding first-party answers during an independent review means withholding leading conclusions—not hiding real requirements or constraints. Reviewing an argument requires showing the argument; handoffs require preserving settled decisions.

A single task can move from independent review to open debate to delegated edits. Re-evaluate responsibilities, materials, and permissions whenever the goal changes. Swapping roles never erases already-seen context—a session that has seen a conclusion can no longer act as a blind judge of it.

## How Files Map to This Division

| Content or file | Primary reader | When read | Not forwarded by default to |
| --- | --- | --- | --- |
| Short MCP tool descriptions | Initiator | When the host exposes tool schemas | Recipient |
| Capabilities, short rules, and observations from `get_collaboration_guidance` | Initiator | Query capabilities alone, or pass both platforms when planning needs observations; skip if unnecessary | Recipient (translate relevant adjustments into concrete task instructions) |
| Relevant sections of this document | Initiator; workflow maintainers | When preparing collaborations, shifting goals, or resolving boundary questions | Recipient (usually needs only the current arrangement) |
| Optional local `guidance/<platform>.md` | Initiator; observation maintainers | On demand for self/target notes with source and confidence | Recipient (never forward raw notes or trait evaluations wholesale) |
| Current task prompt and concrete reminders | Recipient | At start and when requirements change | Unrelated prep logs or other platform profiles |
| Current question, materials, constraints, and dependencies | Both participants on that work | Minimal necessary slice at start; supplement on gaps | Uninvolved collaborators |
| Returned answers and key evidence | Initiator; integrator/verifier | When receiving, comparing, or adopting work | Another reviewer who has not yet formed an independent opinion |
| [Tool Reference](reference.md), dev docs, full chats, logs, source, and tests | Maintainers; parties tracing or debugging | Only when relevant to the task | Routine collaborations |

Visibility follows purpose: if the task is to review this repository's README, the README is task material; if debugging a launch failure, relevant logs are needed. Even the initiator expands history selectively rather than loading everything by default.

## Observations: Guiding Tendencies, Calibrated per Task

Usage notes help choose how to frame a task—they never dictate fixed roles or guarantee a model behaves a certain way on the current task. Always record source, examples, and applicability conditions.

Explicit user instructions govern goals and permissions; current materials and observed behavior govern judgment; prior notes are only a starting hint. Adjust or retire notes that stop matching live behavior, and re-observe after model, CLI, or environment changes.

At the end of a task, record only concrete, reusable observations (e.g., "completed missing verification steps unprompted" or "missed one requirement"), keeping both supporting examples and counterexamples rather than turning a single impression into a permanent label.

## Collecting Results & Finishing

Verify outputs against their intended use. Resolve factual disagreements with primary sources, calculations, tests, or counterexamples; escalate goal conflicts, preferences, authorization boundaries, or decision-changing uncertainties to the user.

Honor explicit output formats first. Include rationale, verification, and uncertainties as needed without padding unused sections. Stop once the goal is met; continue only for concrete gaps where extra time and quota are worthwhile.

## Sharing File-Read Coverage

Participants may share which files they read so each side can decide what to verify independently; reading the same file twice is fine. During blind second opinions, defer sharing paths that would reveal conclusions until initial judgment completes.

Share only task-relevant relative paths and line ranges, distinguishing read, failed read, search hit only, and explicitly unread files; mark unrecorded files as unknown. Reading a slice does not prove the full file was read or verified.

Currently the initiator passes known coverage in `context` and the recipient notes consulted evidence in its answer as needed. The MCP server does not watch other host tools or infer file reads from host chat history.

## Session & Material Sizing

Scope sessions to a collaboration goal rather than reusing one endless thread per platform. Continue when history remains useful; start a new session for independent opinions, unrelated tasks, or when excluding prior context. Codex and Claude Code support `single-use` to prevent continuation. A `resumable` session on any platform can also stop after one turn.

For large materials, decide what this turn actually needs. When the workspace is readable, prefer referencing file paths, symbols, and constraints rather than pasting large dumps, and do not add an extra model call just to filter context the initiator can scope directly. Continuations send only incremental instructions and new evidence.

Read short answers in full; for long answers, inspect size and the local structure index first, then fetch full text, selected sections, or ranges as needed. Never treat the section index as a summary when verbatim review is required. Prompt cache reuse is a performance optimization only—never keep stale or biasing history just to chase a cache hit.

See [Sessions, History, and Usage](reference.md#sessions-history-and-usage) for exact parameters, usage semantics, and limits.

## Current Implementation & Boundaries

Platform capabilities and usage observations are managed separately. The initiator can query the catalog or a single platform's capabilities—distinguishing prompt instructions, native tool/sandbox limits, and `tested` / `configured_not_tested` / `not_integrated` status—without spawning CLIs or making network calls on every check (`last_checked` notes the last verified environment).

When hard read boundaries are required, check exact scope and verification status. `require_verified_read_boundary` rejects launches if no verified native read boundary exists—prompt wording never substitutes for it. Per-file allowlists are not implemented and unknown parameters are rejected strictly.

| Area | Current code | Remaining initiator judgment |
| --- | --- | --- |
| Querying platforms and observations | One endpoint queries capabilities alone or returns short rules + self/target observations (deduplicated when both match) | Decide whether capabilities fit, whether versions need checking, and which notes apply; skip for simple tasks |
| Recipient prompt framing | Adds sender/reply metadata, short execution rules, permission summary, and explicit task materials without platform observations or prep notes | Translate relevant adjustments into concrete requirements; share specific observation items only when explicitly discussing them |
| Materials and history | Passes `prompt` and optional `context`; never forwards parent chat; follow-ups retain the current task chain's native history | Select the right slice per goal and stage |
| Reference docs, this doc, and raw observations | Never auto-injected into recipients | Consult by role and need rather than expanding wholesale |

**Receiving context and owning the reply are separate.** Users can send an interjection to both sides while choosing only one responder, or sync context silently. Cards record input origin without verifying human identity; `initiator_model` labels the initiating model without granting permissions. See [Card Interjections and Undo](reference.md#card-interjections-and-undo) for delivery timing.

Guidance files under `guidance/` are read lazily and cached once per platform inside the MCP server process; task execution and ordinary queries never read them. Restart MCP after editing observation files. Spawned workers cannot call the guidance endpoint.

The bridge separates reference material from execution input, while concrete selection stays with the initiator. If the initiator explicitly writes observations into a prompt, the server does not filter them out.

Access control is verified separately: omitting a file from a prompt does not prevent a CLI from reading it. Verify real directory isolation or permissions when confidentiality matters; per-file allowlists and automatic material snapshots are not implemented.

Future improvements follow confirmed user gaps:

- Prefer existing MCP calls and natural-language framing with lazy short loads.
- Evaluate cost vs. benefit for every new file read, history scan, lock, process, or cache; never re-scan full history on routine queries.
- Complete logic and performance checks within the same change cycle with recorded evidence, avoiding redundant re-audits once verification is sufficient.
