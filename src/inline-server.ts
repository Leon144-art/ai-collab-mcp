import { diagnostic } from './diagnostics.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Manager } from './manager.js';

const uri = 'ui://ai-collab/conversation-v8.html';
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

  server.server.oninitialized = () => {
    server.server.oninitialized = undefined;
    // Codex discovers global views from tool metadata, without advertising an
    // MCP Apps extension. Client identity selects presentation, never access.
    const codex = server.server.getClientVersion()?.name === 'codex-mcp-client';
    const extensions = server.server.getClientCapabilities()?.extensions;
    const agy = extensions?.['com.google.antigravity/ui'];
    // Antigravity CLI ignores app-only visibility. Keep its capability gate.
    const agyGlobal = extensions?.['io.modelcontextprotocol/ui'] && agy && 'entrypoints' in agy &&
      Array.isArray(agy.entrypoints) && agy.entrypoints.includes('global');
    if (!codex && !agyGlobal) return;
    const resourceUri = 'ui://ai-collab/replay-v2.html';
    const title = '协作回看';
    const annotations = { readOnlyHint: true, openWorldHint: false };
    server.registerResource('collaboration-replay', resourceUri, { title, mimeType, _meta: resourceMeta }, async () => {
      manager.checkChild();
      const [card, parts] = await Promise.all([
        readFile(new URL('./inline.html', import.meta.url), 'utf8'),
        readFile(new URL('./replay-parts.json', import.meta.url), 'utf8'),
      ]);
      const { navigation, client } = JSON.parse(parts);
      const text = card.replace('<!-- replay-navigation -->', () => navigation)
        .replace('/* replay-client */', () => client);
      return { contents: [{ uri: resourceUri, mimeType, text, _meta: resourceMeta }] };
    });
    server.registerTool('replay_collaboration', {
      title, description: 'Open read-only collaboration history from the sidebar.',
      inputSchema: z.strictObject({}), annotations,
      _meta: {
        ui: { resourceUri, visibility: ['app'] },
        ...(codex
          ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } }
          : { 'com.google.antigravity/ui': { entrypoints: [{ type: 'global', title }] } }),
      },
    }, async () => {
      manager.checkChild();
      return { content: [{ type: 'text', text: '请在协作回看页面选择公开会话。' }] };
    });
    let reader: Promise<import('./replay.js').Replay> | undefined;
    server.registerTool('replay_event', {
      description: 'Internal read-only history navigation. Never call from a model.',
      inputSchema: z.strictObject({
        action: z.enum(['list', 'open', ...eventSchema.shape.action.exclude(['sync']).options]),
        task: uuid.optional(), key: uuid.optional(), index: eventSchema.shape.index, offset: eventSchema.shape.offset,
      }), annotations, _meta: appOnly,
    }, async (input, extra) => {
      try {
        manager.checkChild();
        reader ??= import('./replay.js').then(({ Replay }) => new Replay(manager));
        const replay = await (await reader).handle(input, extra.signal);
        return { content: [{ type: 'text', text: '已读取协作回看数据。' }], _meta: { replay } };
      } catch (e) { return reply(diagnostic(e), true); }
    });
  };
}
