#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Manager, startSchema, continueSchema, controlSchema, type summary } from './manager.js';
import { settingsFromEnv } from './settings.js';
import { PlanningGuidance } from './guidance.js';
import { providerIds } from './platforms.js';
import { taskResponse } from './responses.js';
import { describeSessionControl } from './session-controls.js';
import { describeTaskCapability, taskCapabilityIds } from './task-capabilities.js';

const manager = new Manager(settingsFromEnv());
const planningGuidance = new PlanningGuidance(undefined, manager.modelConfiguration);
const server = new McpServer({ name: 'ai-collab', version: '0.1.0' }, {
  instructions: 'Use native CLI collaboration only when authorized. Each follow-up is explicit. No automatic retries or config changes. '
    + 'Reuse the user’s clear recipient and model choice in this chat. Ask if unclear. Never infer it from defaults, examples, permission lists or other chats. '
    + 'Only the user may edit the external model policy. Never create, edit or redirect it or switch models to bypass a refusal. '
    + 'Send only necessary evidence. Keep observations private unless discussing them. Verify provider reports. '
    + 'Use wait_until_done:true once for answers. Do not poll. Tasks survive disconnects. Save IDs and cancel unwanted work explicitly.',
});

async function call(action: () => Promise<unknown>) {
  try {
    manager.checkChild();
    const data = await action();
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
  }
}

const responseWait = z.number().int().min(0).max(45).optional()
  .describe('Short wait in seconds. Zero returns immediately.');
const waitUntilDone = z.boolean().describe('Wait once until stopped. Client timeout must cover runtime.');
const waitFields = { wait_seconds: responseWait, wait_until_done: waitUntilDone.default(false) };
const validWait = (input: { wait_seconds?: number; wait_until_done?: boolean }) => !input.wait_until_done || input.wait_seconds === undefined;
const waitConflict = { message: 'Choose wait_until_done or wait_seconds, not both.' };

async function startedResponse(report: ReturnType<typeof summary>, seconds: number | undefined, untilDone: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!seconds && !untilDone) return taskResponse(report);
  // Wait after releasing the launch lock; the worker and other clients must remain free to run.
  const result = await manager.get(report.task_id, undefined, undefined, seconds, undefined, undefined, undefined, { untilDone, signal });
  if ('tasks' in result) throw new Error('Expected a single task.');
  return taskResponse(result);
}

server.registerTool('get_collaboration_guidance', {
  description: 'Optional initiator guidance. Select one topic, capability or operation. Metadata does not verify login. '
    + 'Without a selector, omit IDs for the catalog, give one for details or both for planning with observations.',
  inputSchema: z.object({
    initiator: z.enum(providerIds).optional().describe('Organizing platform.'),
    recipient: z.enum(providerIds).optional().describe('Target platform.'),
    include_observations: z.boolean().optional().describe('Included by default in full guidance with both IDs.'),
    include_model_config: z.boolean().default(false).describe('Read local model settings/cache for targets, models or full guidance.'),
    topic: z.enum(['targets', 'observations', 'models', 'permissions', 'delivery']).optional().describe('targets: allowed IDs, optionally compare local models. Observations need both participants.'),
    operation: z.enum(['compact']).optional().describe('Operation and options.'),
    capability: z.enum(taskCapabilityIds).optional().describe('Enforcement and verification.'),
  }).strict().refine(input => [input.operation, input.capability, input.topic].filter(Boolean).length < 2, { message: 'Query one topic, operation or task capability at a time.' })
    .refine(input => !(input.topic === 'targets' && input.include_observations), { message: 'Request observations separately.' })
    .refine(input => !((input.operation || input.capability || input.topic === 'delivery') && (input.include_model_config || input.include_observations === true)), { message: 'Request model configuration or observations separately or omit the capability/operation/delivery selector.' }),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
}, input => call(async () => input.topic === 'targets' ? manager.targets(input.recipient, input.include_model_config) : input.topic === 'delivery' ? {
  audience: 'initiator', delivery: { mode: 'pending_tool_response', option: 'wait_until_done:true',
    answer_lookup_default: 'wait_until_stopped',
    unsolicited_model_wakeup: false, recommended_client_tool_timeout_seconds: 3660,
    note: 'The bridge waits locally and returns the answer once the task stops. No model polling is needed. Aborting/disconnecting stops waiting, not the task; use cancel_task to stop work. The host timeout must cover task runtime (up to 3600 seconds).' },
} : input.capability ? {
  audience: 'initiator', task_capabilities: (input.recipient ? [input.recipient] : providerIds).map(provider => describeTaskCapability(provider, input.capability!)),
} : input.operation ? {
  audience: 'initiator', operations: (input.recipient ? [input.recipient] : providerIds).map(provider => describeSessionControl(provider, input.operation)),
} : ({
  ...await planningGuidance.get(input.initiator, input.recipient, input.include_observations, input.include_model_config, input.topic),
  ...(input.topic === 'observations' || input.topic === 'permissions' ? {} : { model_access_policy: await manager.modelPolicy.describe() }),
})));

server.registerTool('start_task', {
  description: 'Start with the user’s chosen provider and model in this chat. Ask if unclear. Send only relevant evidence, preferably paths and symbols. '
    + 'No parent history or observations attached. Clean and read-only do not hide files. No recursive delegation. Wait once for answers or return immediately for parallel work.',
  inputSchema: startSchema.extend(waitFields).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, ...input }, extra) => call(async () => {
  extra.signal.throwIfAborted();
  return startedResponse(await manager.start(input), wait_seconds, wait_until_done, extra.signal);
}));

server.registerTool('get_task', {
  description: 'Task ID alone waits for the answer once. Omit ID for 20 recent statuses. Explicit selectors or details return immediately unless asked to wait. '
    + 'Short replies return whole, large replies as an index. Use include_result:false for status only. For full saved errors add details:true.',
  inputSchema: z.object({
    task_id: z.string().optional(),
    ...waitFields,
    wait_until_done: waitUntilDone.optional(),
    output_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    output_limit: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().describe('UTF-16 units, expanded to preserve surrogate pairs.'),
    include_result: z.boolean().optional().describe('True for full or selected text, false for status only. Omit for automatic text/index.'),
    sections: z.array(z.string().min(1).max(20)).min(1).max(128).optional().describe('Section IDs. Ranges merge in source order.'),
    index_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe('Zero or result_index.next_offset.'),
    details: z.boolean().default(false).describe('Add diagnostic metadata.'),
  }).strict().refine(validWait, waitConflict),
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
}, (input, extra) => call(async () => {
  const untilDone = input.wait_until_done ?? (input.task_id !== undefined && input.wait_seconds === undefined && input.include_result === undefined
    && input.sections === undefined && input.output_offset === undefined && input.output_limit === undefined && input.index_offset === undefined && !input.details);
  const report = await manager.get(input.task_id, input.output_offset, input.output_limit, input.wait_seconds, input.include_result, input.sections, input.index_offset,
    { untilDone, signal: extra.signal });
  if (input.details) return report;
  if ('tasks' in report) return { ...report, tasks: report.tasks.map(task => taskResponse(task, true)) };
  return taskResponse(report, false, input.include_result === true || input.sections !== undefined || input.output_limit !== undefined || input.output_offset !== undefined);
}));

server.registerTool('continue_task', {
  description: 'Resume the latest stopped turn, including failures with a session ID. Send only new instructions and evidence. '
    + 'New task ID, same history, model, directory and write access. No bridge idle expiry. Wait once for the answer.',
  inputSchema: continueSchema.extend(waitFields).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, ...input }, extra) => call(async () => {
  extra.signal.throwIfAborted();
  return startedResponse(await manager.continue(input), wait_seconds, wait_until_done, extra.signal);
}));

server.registerTool('cancel_task', {
  description: 'Cancel active execution; confirm stopped status with get_task. Finished tasks stay unchanged. Completed file edits are not undone.',
  inputSchema: z.object({ task_id: z.string() }).strict(),
  annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
}, input => call(async () => taskResponse(await manager.cancel(input.task_id))));

server.registerTool('control_session', {
  description: 'Request native, verified compaction on the latest stopped resumable turn. May consume quota. Check operation guidance for options. Returns a task ID or waits for completion.',
  inputSchema: controlSchema.extend(waitFields).refine(validWait, waitConflict),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
}, ({ wait_seconds, wait_until_done, ...input }, extra) => call(async () => {
  extra.signal.throwIfAborted();
  return startedResponse(await manager.control(input), wait_seconds, wait_until_done, extra.signal);
}));

await server.connect(new StdioServerTransport());
