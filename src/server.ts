#!/usr/bin/env node
import { initiatorHint } from './model-label.js';
import { projectVersion } from './version.js';
import { initializeLocale, ui, withLocale } from './locale.js';
import type { ApprovalTicket } from './card-approvals.js';
import { diagnostic } from './diagnostics.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Manager, conversationId, startSchema, continueSchema, controlSchema, type summary } from './manager.js';
import { settingsFromEnv } from './settings.js';
import { PlanningGuidance } from './guidance.js';
import { providerIds } from './platforms.js';
import { canPrompt } from './types.js';
import { queryFields, queryTasks } from './task-query.js';
import { taskResponse } from './responses.js';
import { registerInline } from './inline-server.js';
import { showTask } from './view-client.js';
import { viewDefaults, viewMode } from './view-defaults.js';
import { describeSessionControl } from './session-controls.js';
import { describeTaskCapability, taskCapabilityIds } from './task-capabilities.js';

const manager = new Manager(settingsFromEnv());
const planningGuidance = new PlanningGuidance(undefined, manager.modelConfiguration);
const server = new McpServer({ name: 'ai-collab', version: projectVersion }, {
  instructions: 'Use native CLI collaboration only when authorized. Each follow-up is explicit. No automatic retries or config changes. '
    + 'Reuse the user’s clear recipient and model choice in this chat. Ask if unclear. Never infer it from defaults, examples, permission lists or other chats. '
    + 'Only the user may edit the external model policy. Never create, edit or redirect it or switch models to bypass a refusal. '
    + 'Ask directly. Preserve user constraints. Do not add tool restrictions or report templates by default. Read-only files and independent review do not imply offline work. '
    + 'Send only necessary evidence. Keep observations private unless discussing them. Verify provider reports. '
    + 'For answers, wait once with wait_until_done:true after display setup. Do not poll. Tasks survive disconnects. Save IDs and cancel unwanted work explicitly.',
});

function call(meta: Record<string, unknown> | undefined, action: () => Promise<unknown>) {
  return withLocale(meta, async () => {
    try {
      manager.checkChild();
      const data = await action();
      return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: diagnostic(error) }] };
    }
  });
}

const responseWait = z.number().int().min(0).max(45).optional()
  .describe('Short wait in seconds. Zero returns immediately.');
const waitUntilDone = z.boolean().describe('Wait once until stopped. Client timeout must cover runtime.');
const waitFields = { wait_seconds: responseWait, wait_until_done: waitUntilDone.default(false) };
const view = z.union([z.boolean(), z.literal('conversation')]).optional()
  .describe('true: shared dashboard. conversation: read-only link scoped to this thread. Open a returned view_url only once.');
const launchView = viewMode.optional()
  .describe('Omit unless the user overrides the display. Start uses recipient defaults, resume inherits. false: background, true: web, native: provider UI, inline: card. Open a returned view_url once.');
const validWait = (input: { wait_seconds?: number; wait_until_done?: boolean }) => !input.wait_until_done || input.wait_seconds === undefined;
const waitConflict = { message: 'Choose wait_until_done or wait_seconds, not both.' };

async function startedResponse(report: ReturnType<typeof summary> | ApprovalTicket, seconds: number | undefined, untilDone: boolean, signal: AbortSignal, display?: boolean) {
  signal.throwIfAborted();
  if (report.status === 'awaiting_approval') return report;
  // Return the ID before a native prompt can block an unmounted live card.
  const review = manager.approvals?.enabled && 'approval_mode' in report && canPrompt(report.approval_mode, report.provider);
  const waiting = !review && (!!seconds || untilDone);
  const inline = report.view === 'inline' ? {
    view: 'inline', view_hint: !report.parent_id ? 'Call show_collaboration once with task_id.'
      : report.inlineMayBePaused
        ? 'Previous card may be paused. Call show_collaboration once with this task_id unless a visible card is syncing.'
        : 'Reuse a visible syncing card. If missing, paused or out of view, call show_collaboration once with this task_id.',
  } : undefined;
  // An open page can follow immediately. Otherwise issue a fresh URL only when we can return it.
  const shown = display ? await showTask(manager.store, report.task_id, waiting ? 'connected' : 'dashboard') : undefined;
  if (!waiting) return { ...taskResponse(report), ...shown, ...inline,
    ...(review && !inline ? { approval_hint: 'For live approval, open an interactive card with show_collaboration before waiting with get_task.' } : {}) };
  // Wait after releasing the launch lock; the worker and other clients must remain free to run.
  const result = await manager.get(report.task_id, undefined, undefined, seconds, undefined, undefined, undefined, { untilDone, signal });
  if ('tasks' in result) throw new Error('Expected a single task.');
  return display ? { ...taskResponse(result), ...(shown ?? await showTask(manager.store, report.task_id)) } : { ...taskResponse(result), ...inline };
}

const guidanceTool = server.registerTool('get_collaboration_guidance', {
  description: 'Optional initiator guidance. Select one topic, capability or operation. Metadata does not verify login. '
    + 'Without a selector, omit IDs for the catalog, give one for details or both for planning with observations.',
  inputSchema: z.object({
    initiator: z.enum(providerIds).optional().describe('Organizing platform.'),
    recipient: z.enum(providerIds).optional().describe('Target platform.'),
    include_observations: z.boolean().optional().describe('Included by default in full guidance with both IDs.'),
    include_model_config: z.boolean().default(false).describe('Read local model settings/cache for targets, models or full guidance.'),
    topic: z.enum(['targets', 'observations', 'models', 'efforts', 'permissions', 'delivery']).optional().describe('targets: allowed IDs. efforts: native levels for recipient and model. delivery: waiting and display defaults. Observations need both participants.'),
    model: z.string().trim().min(1).max(100).optional().describe('Model ID for efforts only.'),
    operation: z.enum(['compact']).optional().describe('Operation and options.'),
    capability: z.enum(taskCapabilityIds).optional().describe('Enforcement and verification.'),
  }).strict().refine(input => [input.operation, input.capability, input.topic].filter(Boolean).length < 2, { message: 'Query one topic, operation or task capability at a time.' })
    .refine(input => !(input.topic === 'targets' && input.include_observations), { message: 'Request observations separately.' })
    .refine(input => input.topic === 'efforts'
      ? !!input.recipient && !!input.model && !input.include_model_config && !input.include_observations
      : input.model === undefined, { message: 'Use model only with topic=efforts and recipient. Request configuration or observations separately.' })
    .refine(input => !((input.operation || input.capability || input.topic === 'delivery') && (input.include_model_config || input.include_observations === true)), { message: 'Request model configuration or observations separately or omit the capability/operation/delivery selector.' }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
}, (input, extra) => call(extra._meta, async () => input.topic === 'efforts' ? manager.modelConfiguration.efforts(input.recipient!, input.model!)
  : input.topic === 'targets' ? manager.targets(input.recipient, input.include_model_config) : input.topic === 'delivery' ? {
  audience: 'initiator', delivery: { mode: 'pending_tool_response', option: 'wait_until_done:true',
    answer_lookup_default: 'wait_until_stopped', default_views: await viewDefaults(manager.settings.viewDefaultsPath),
    unsolicited_model_wakeup: false, recommended_client_tool_timeout_seconds: 3660,
    display: 'Omit view unless the user specifies it. For inline, launch without waiting, call show_collaboration once, then wait once with get_task. Reuse visible syncing cards on follow-up. Do not open the dashboard for inline tasks.',
    note: 'The bridge waits locally and returns the answer once the task stops. No model polling is needed. Aborting/disconnecting stops waiting, not the task; use cancel_task to stop work. The host timeout must cover task runtime (up to 3600 seconds).' },
} : input.capability ? {
  audience: 'initiator', task_capabilities: (input.recipient ? [input.recipient] : providerIds).map(provider => describeTaskCapability(provider, input.capability!)),
} : input.operation ? {
  audience: 'initiator', operations: (input.recipient ? [input.recipient] : providerIds).map(provider => describeSessionControl(provider, input.operation)),
} : ({
  ...await planningGuidance.get(input.initiator, input.recipient, input.include_observations, input.include_model_config, input.topic),
  ...(input.topic === 'observations' || input.topic === 'permissions' ? {} : { model_access_policy: await manager.modelPolicy.describe() }),
})));

const startTool = server.registerTool('start_task', {
  description: 'Start with the user’s chosen provider and model in this chat. Ask if unclear. Send only relevant evidence, preferably paths and symbols. '
    + 'No parent history attached. resume_session_id reuses the recipient’s private context only after local confirmation. Clean and read-only do not hide files. No recursive delegation. Launch without waiting to show a live card. On view=inline call show_collaboration once, then get_task for answers.',
  inputSchema: startSchema.extend({ ...waitFields, view: launchView }).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, view, ...input }, extra) => call(extra._meta, async () => {
  extra.signal.throwIfAborted();
  input.initiator_model ??= initiatorHint(extra._meta);
  const report = await manager.start(input, view, extra.signal);
  return startedResponse(report, wait_seconds, wait_until_done, extra.signal, report.view === true);
}));

const getTool = server.registerTool('get_task', {
  description: 'Task ID alone waits for the answer once. Omit ID for 20 statuses. Use status:active + count_only:true to check activity. Filter recent conversations by title/model substring, provider or status. fields selects metadata only. Follow next_cursor on demand. '
    + 'Short replies return whole, large replies as an index. Use include_result:false for status only. For full saved errors add details:true.',
  inputSchema: z.object({
    task_id: z.string().optional(), conversation_id: conversationId,
    ...queryFields,
    view,
    ...waitFields,
    wait_until_done: waitUntilDone.optional(),
    output_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    output_limit: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().describe('UTF-16 units, expanded to preserve surrogate pairs.'),
    include_result: z.boolean().optional().describe('True for full or selected text, false for status only. Omit for automatic text/index.'),
    sections: z.array(z.string().min(1).max(20)).min(1).max(128).optional().describe('Section IDs. Ranges merge in source order.'),
    index_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe('Zero or result_index.next_offset.'),
    details: z.boolean().default(false).describe('Add diagnostic metadata.'),
  }).strict().refine(validWait, waitConflict).refine(input => !input.view || !!input.task_id, { message: 'Viewing requires a task ID.' }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
}, (input, extra) => call(extra._meta, async () => {
  const selector = input.sections !== undefined || input.output_offset !== undefined || input.output_limit !== undefined;
  if (Object.keys(queryFields).some(key => input[key as keyof typeof input] !== undefined)) {
    if (input.view || input.wait_seconds || input.wait_until_done || input.details || input.include_result || selector || input.index_offset !== undefined)
      throw Error('Metadata queries cannot wait, open views, or return details or results.');
    return queryTasks(manager.store, input, extra.signal);
  }
  const untilDone = input.wait_until_done ?? (input.task_id !== undefined && input.wait_seconds === undefined && input.include_result === undefined
    && !selector && input.index_offset === undefined && !input.details && !input.view);
  const viewOnly = input.view && !untilDone && !input.wait_seconds && !selector && input.index_offset === undefined;
  const include = input.include_result ?? (viewOnly ? false : undefined);
  let seconds = input.wait_seconds;
  if (input.task_id && manager.approvals?.has(input.task_id)) {
    const before = Date.now();
    const approval = await manager.approvals.status(input.task_id, untilDone ? 95 : seconds ?? 0, extra.signal);
    if (approval) return approval;
    if (seconds) seconds = Math.max(0, seconds - (Date.now()-before)/1000);
  }
  const report = await manager.get(input.task_id, input.output_offset, input.output_limit, seconds, include, input.sections, input.index_offset,
    { untilDone, signal: extra.signal, conversationId: input.conversation_id });
  if ('tasks' in report) return input.details ? report : { ...report, tasks: report.tasks.map(task => taskResponse(task, true)) };
  const response = input.details ? report : taskResponse(report, false, input.include_result === true || selector);
  return input.view ? { ...response, ...await showTask(manager.store, report.task_id, input.view === 'conversation' ? 'conversation' : 'dashboard') } : response;
}));

const continueTool = server.registerTool('continue_task', {
  description: 'Resume the latest stopped turn, including failures with a session ID. Send only new instructions and evidence. '
    + 'New task ID, same history, model and directory. Permission increases need local approval. No bridge idle expiry. Follow view_hint for inline cards. Wait once for the answer.',
  inputSchema: continueSchema.extend({ ...waitFields, view: launchView }).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, view, ...input }, extra) => call(extra._meta, async () => {
  extra.signal.throwIfAborted();
  return startedResponse(await manager.continue(input, view, extra.signal), wait_seconds, wait_until_done, extra.signal, view === true);
}));

const cancelTool = server.registerTool('cancel_task', {
  description: 'Cancel active execution; confirm stopped status with get_task. Finished tasks stay unchanged. Completed file edits are not undone.',
  inputSchema: z.object({ task_id: z.string(), conversation_id: conversationId }).strict(),
  annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
}, (input, extra) => call(extra._meta, async () =>
  await manager.approvals?.cancel(input.task_id, input.conversation_id) ?? taskResponse(await manager.cancel(input.task_id, input.conversation_id))));

const controlTool = server.registerTool('control_session', {
  description: 'Request native, verified compaction on the latest stopped resumable turn. May consume quota. Check operation guidance for options. Returns a task ID or waits for completion.',
  inputSchema: controlSchema.extend(waitFields).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, ...input }, extra) => call(extra._meta, async () => {
  extra.signal.throwIfAborted();
  return startedResponse(await manager.control(input), wait_seconds, wait_until_done, extra.signal);
}));

const showTool = registerInline(server, manager);
const transport = new StdioServerTransport();
// The SDK forwards initialize to the transport listener before validating the
// standard fields. Capture optional client metadata before tools are listed.
let initialized = false;
transport.onmessage = message => {
  if (initialized || !('method' in message) || message.method !== 'initialize' || !('id' in message)) return;
  initialized = true;
  initializeLocale(message.params?._meta);
  guidanceTool.title = ui('查看协作选项', 'Check collaboration options');
  startTool.title = ui('发起协作', 'Start collaboration');
  getTool.title = ui('查看协作进度和结果', 'Check progress and results');
  continueTool.title = ui('继续协作', 'Continue collaboration');
  cancelTool.title = ui('停止协作', 'Stop collaboration');
  controlTool.title = ui('管理原生会话', 'Manage native session');
  showTool.title = ui('协作对话', 'Collaboration');
};
await server.connect(transport);
