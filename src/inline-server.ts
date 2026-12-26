import { diagnostic } from './diagnostics.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Manager } from './manager.js';

const uri = 'ui://ai-collab/conversation-v6.html';
const mimeType = 'text/html;profile=mcp-app';
const uuid = z.string().pipe(z.uuid());
const eventSchema = z.strictObject({
  key: uuid, task: uuid, action: z.enum(['sync', 'more', 'earlier', 'later', 'request', 'tools', 'tool', 'files', 'usage', 'runtime']),
  index: z.int().min(0).max(127).optional(), revision: z.string().max(128).optional(), offset: z.int().nonnegative().optional(),
});
const sendSchema = z.strictObject({
  key: uuid, task: uuid, action: z.enum(['send', 'withdraw', 'clear']),
  notice_id: uuid.optional(),
  silent: z.boolean().optional(), steer: z.boolean().optional(),
  prompt: z.string().trim().min(1).max(4000).optional(),
});

export type InlineEvent = z.infer<typeof eventSchema> | z.infer<typeof sendSchema>;

export function registerInline(server: McpServer, manager: Manager) {
  let inbox: Promise<import('./inline.js').InlineCards> | undefined;
  const cards = () => inbox ??= import('./inline.js').then(({ InlineCards }) => new InlineCards(manager));
  const reply = (value: unknown, isError = false) => ({
    content: [{ type: 'text' as const, text: isError ? String(value) : JSON.stringify(value) }], isError,
  });
  const resourceMeta = { ui: { prefersBorder: false } };
  server.registerResource('collaboration', uri, { mimeType, _meta: resourceMeta }, async () => {
    manager.checkChild();
    const text = await readFile(new URL('./inline.html', import.meta.url), 'utf8');
    return { contents: [{ uri, mimeType, text, _meta: resourceMeta }] };
  });
  server.registerTool('show_collaboration', {
    title: '协作对话',
    description: 'Attach the latest turn of an existing conversation. Reuse visible syncing cards. Reattach once if paused or out of view. Enable input only for requested user interjections.',
    inputSchema: z.strictObject({
      task_id: uuid, allow_input: z.boolean().optional(),
      initiator_model: z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional()
        .describe('Current initiating model display name when known. Omit if unknown. Never use a client name.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: uri }, 'openai/ui': { preferredModelDisplayMode: 'inline' } },
  }, async input => {
    try {
      manager.checkChild();
      const key = randomUUID();
      const task = await (await cards()).attach(key, input.task_id, input.allow_input === true);
      return { ...reply({ task_id: task.id, status: task.status }), _meta: { card: { key, task: task.id, initiator: input.initiator_model ?? task.initiatorModel } } };
    } catch (e) { return reply(diagnostic(e), true); }
  });
  const handle = async (input: InlineEvent, extra: { signal: AbortSignal }) => {
    try {
      manager.checkChild();
      return reply(await (await cards()).handle(input, extra.signal));
    } catch (e) { return reply(diagnostic(e), true); }
  };
  const appOnly = { ui: { visibility: ['app'] } };
  server.registerTool('inline_event', {
    description: 'Internal card updates. Never call from a model.',
    inputSchema: eventSchema, _meta: appOnly,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, handle);
  server.registerTool('inline_message', {
    description: 'Card send or withdraw. Never call from a model.',
    inputSchema: sendSchema, _meta: appOnly,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, handle);
}
