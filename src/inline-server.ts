import { automatic, ui, withLocale } from './locale.js';
import { initiatorHint } from './model-label.js';
import { diagnostic } from './diagnostics.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { CardApprovals } from './card-approvals.js';
import { cardResource } from './card-resource.js';
import { z } from 'zod';
import { providerIds } from './platforms.js';
import { defaultsSchema } from './permission-defaults.js';
import { permissionSchema } from './permissions.js';
import type { Manager } from './manager.js';

const suffix = automatic ? '.auto' : ui('', '.en');
const uri = 'ui://ai-collab/conversation-v21' + suffix + '.html';
const mimeType = 'text/html;profile=mcp-app';
const uuid = z.string().pipe(z.uuid());
const eventSchema = z.strictObject({
  key: uuid, task: uuid, action: z.enum(['sync', 'more', 'earlier', 'later', 'request', 'tools', 'tool', 'files', 'usage', 'runtime']),
  index: z.int().min(0).max(127).optional(), revision: z.string().max(128).optional(), offset: z.int().nonnegative().optional(),
  idle: z.boolean().optional(), wait_ms: z.int().min(1).max(12_000).optional(), folded: z.boolean().optional(), pages: z.int().min(1).max(8).optional(),
});
const sendSchema = z.strictObject({
  key: uuid, task: uuid, action: z.enum(['send', 'withdraw', 'clear', 'allow', 'deny', 'stop', 'configure', 'defaults']), token: uuid.optional(),
  notice_id: uuid.optional(), draft_id: uuid.optional(),
  permissions: permissionSchema.optional(), defaults: defaultsSchema.optional(),
  silent: z.boolean().optional(), steer: z.boolean().optional(),
  prompt: z.string().trim().min(1).max(4000).optional(),
});

export type InlineEvent = z.infer<typeof eventSchema> | z.infer<typeof sendSchema>;

export function registerInline(server: McpServer, manager: Manager) {
  let editorRoot: string | undefined;
  // Fail closed before initialization and on hosts without isolated app metadata.
  if (process.env.AI_COLLAB_APPROVAL !== 'system') manager.approvals = new CardApprovals(false);
  let inbox: Promise<import('./inline.js').InlineCards> | undefined;
  const cards = () => inbox ??= import('./inline.js').then(({ InlineCards }) => new InlineCards(manager, true));
  const reply = (value: unknown, isError = false) => ({
    content: [{ type: 'text' as const, text: isError ? String(value) : JSON.stringify(value) }], isError,
  });
  const resourceMeta = { ui: { prefersBorder: false } };
  server.registerResource('collaboration', uri, { mimeType, _meta: resourceMeta }, async (_, extra) => {
    manager.checkChild();
    const text = await withLocale(extra._meta, () => cardResource());
    return { contents: [{ uri, mimeType, text, _meta: resourceMeta }] };
  });
  const show = server.registerTool('show_collaboration', {
    description: 'Attach the latest turn of an existing conversation. Reuse visible syncing cards. Reattach once if paused or out of view. Interjections are enabled by default. Set allow_input to false for a read-only card.',
    inputSchema: z.strictObject({
      task_id: uuid, allow_input: z.boolean().default(true),
      initiator_model: z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional()
        .describe('Current initiating model display name when known. Omit if unknown. Never use a client name.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: uri }, 'openai/ui': { preferredModelDisplayMode: 'inline' } },
  }, (input, extra) => withLocale(extra._meta, async () => {
    try {
      manager.checkChild();
      const key = randomUUID();
      const task = await (await cards()).attach(key, input.task_id, input.allow_input);
      return { ...reply({ task_id: task.id, status: task.status }), _meta: { card: {
        key, task: task.id, initiator: input.initiator_model ?? task.initiatorModel ?? initiatorHint(extra._meta), editor: editorRoot ? 'vscode' : undefined,
      } } };
    } catch (e) { return reply(diagnostic(e), true); }
  }));
  const handle = (input: InlineEvent, extra: { signal: AbortSignal; _meta?: Record<string, unknown> }) => withLocale(extra._meta, async () => {
    try {
      manager.checkChild();
      const live = await cards();
      const value = await live.handle(input, extra.signal);
      if (input.action === 'sync' && !('unchanged' in value)) {
        const approval = live.approval(input.key, input.task);
        if (approval) return { ...reply(value), _meta: { approval } };
      }
      return reply(value);
    } catch (e) { return reply(diagnostic(e), true); }
  });
  const appOnly = { ui: { visibility: ['app'] } };
  server.registerTool('inline_event', {
    description: 'Internal card updates. Never call from a model.',
    inputSchema: eventSchema, _meta: appOnly,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, handle);
  server.registerTool('inline_message', {
    description: 'Card input, permissions, model preferences, approval or stop. Never call from a model.',
    inputSchema: sendSchema, _meta: appOnly,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, handle);

  server.server.oninitialized = () => {
    server.server.oninitialized = undefined;
    // Codex discovers global views from tool metadata, without advertising an
    // MCP Apps extension. Client identity is a compatibility hint, not authentication.
    const codex = server.server.getClientVersion()?.name === 'codex-mcp-client';
    const extensions = server.server.getClientCapabilities()?.extensions;
    const agy = extensions?.['com.google.antigravity/ui'];
    // Antigravity CLI ignores app-only visibility. Keep its capability gate.
    const entries = extensions?.['io.modelcontextprotocol/ui'] && agy && 'entrypoints' in agy &&
      Array.isArray(agy.entrypoints) ? agy.entrypoints : [];
    const global = codex || entries.includes('global');
    const pane = !codex && entries.includes('aux_pane');
    if (!global && !pane) return;
    if (manager.approvals) manager.approvals = new CardApprovals(true);
    editorRoot = process.env.AI_COLLAB_VSCODE_ROOT;
    const annotations = { readOnlyHint: true, openWorldHint: false };
    if (global) {
      const resourceUri = 'ui://ai-collab/replay-v12' + suffix + '.html';
      const title = ui('协作回看', 'Collaboration history');
      server.registerResource('collaboration-replay', resourceUri, { title, mimeType, _meta: resourceMeta }, async (_, extra) => {
        manager.checkChild();
        const text = await withLocale(extra._meta, () => cardResource(true));
        return { contents: [{ uri: resourceUri, mimeType, text, _meta: resourceMeta }] };
      });
      server.registerTool('replay_collaboration', {
        title, description: 'Open collaboration history from the sidebar.',
        inputSchema: z.strictObject({}), annotations,
        _meta: {
          ui: { resourceUri, visibility: ['app'] },
          ...(codex
            ? { 'openai/ui': { entrypoints: [{ type: 'global' }] } }
            : { 'com.google.antigravity/ui': { entrypoints: [{ type: 'global', title }] } }),
        },
      }, (_, extra) => withLocale(extra._meta, async () => {
        manager.checkChild();
        return { content: [{ type: 'text', text: ui('请在协作回看页面选择公开会话。', 'Select a public conversation in Collaboration history.') }] };
      }));
    }
    if (pane) {
      // Antigravity treats entrypoint tools as non-inline. Never add one to show_collaboration.
      const resourceUri = 'ui://ai-collab/pane-v4' + suffix + '.html';
      const title = ui('协作面板', 'Collaboration panel');
      const session = randomUUID();
      server.registerResource('collaboration-pane', resourceUri, { title, mimeType, _meta: resourceMeta }, async (_, extra) => {
        manager.checkChild();
        const text = await withLocale(extra._meta, () => cardResource('pane'));
        return { contents: [{ uri: resourceUri, mimeType, text, _meta: resourceMeta }] };
      });
      server.registerTool('pane_collaboration', {
        title, description: 'Open the collaboration picker in the side pane.',
        inputSchema: z.strictObject({}), annotations,
        _meta: { ui: { resourceUri, visibility: ['app'] },
          'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title }] } },
      }, () => {
        manager.checkChild();
        return { content: [{ type: 'text', text: title }], _meta: { pane: session } };
      });
      server.registerTool('pane_connection', {
        description: 'Connect or disconnect a selected public conversation in the side pane.',
        inputSchema: z.strictObject({ pane: uuid, task: uuid.optional(), disconnect: uuid.optional() }),
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, _meta: appOnly,
      }, (input, extra) => withLocale(extra._meta, async () => {
        try {
          manager.checkChild();
          if (input.pane !== session || !!input.task === !!input.disconnect) throw Error('Invalid pane session');
          const live = await cards();
          if (input.disconnect) {
            live.disconnect(input.disconnect);
            return reply({ disconnected: true });
          }
          const key = randomUUID();
          const task = await live.attach(key, input.task!, true, true);
          return { ...reply({ connected: true }), _meta: { card: {
            key, task: task.id, initiator: task.initiatorModel, editor: editorRoot ? 'vscode' : undefined,
          } } };
        } catch (e) { return reply(diagnostic(e), true); }
      }));
    }
    let reader: Promise<import('./replay.js').Replay> | undefined;
    // Local opt-in only. App-only visibility and random card keys do not
    // authenticate a human. Keep this action separate from read-only replay.
    if (editorRoot) server.registerTool('open_file_reference', {
      description: 'Open a cited project file in VS Code on a user click.',
      inputSchema: z.strictObject({ key: uuid, task: uuid, href: z.string().min(1).max(4096), replay: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, _meta: appOnly,
    }, (input, extra) => withLocale(extra._meta, async () => {
      try {
        manager.checkChild();
        const binding = input.replay ? await reader : await inbox;
        if (!binding || !editorRoot) throw Error('Missing card');
        await binding.openReference(input.key, input.task, input.href, editorRoot, extra.signal);
        return reply({ opened: true });
      } catch { return reply(ui('无法在编辑器中打开该位置。', 'Could not open this location in the editor.'), true); }
    }));
    const selection = z.strictObject({ provider: z.enum(providerIds), model: z.string().min(1).max(100) });
    server.registerTool('replay_manage', {
      description: 'Sidebar history controls only. Never call from a model.',
      inputSchema: z.strictObject({
        action: z.enum(['archive', 'unarchive', 'trash', 'restore', 'purge', 'empty', 'confirm', 'organize', 'save_defaults']),
        preference: selection.extend({ draft_id: uuid.optional(), defaults: defaultsSchema }).optional(),
        edit: z.strictObject({
          action: z.enum(['create_project','rename_project','remove_project','rename','favorite','move']),
          task: uuid.optional(), target: uuid.optional(), project: z.string().max(36).optional(),
          name: z.string().max(100).optional(), favorite: z.boolean().optional(),
        }).optional(),
        key: uuid, task: uuid.optional(), token: uuid.optional(),
      }), annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, _meta: appOnly,
    }, (input, extra) => withLocale(extra._meta, async () => {
      try {
        manager.checkChild();
        if (!reader) throw Error('No history view');
        const replay = await (await reader).manage(input, extra.signal);
        return { content: [{ type: 'text', text: ui('已处理回看请求。', 'Processed history request.') }], _meta: { replay } };
      } catch {
        if (input.action === 'save_defaults') return reply(ui('未保存。请重新打开模型权限，核对最新设置和授权。', 'Not saved. Reopen Model defaults to check current settings and access.'), true);
        if (input.action === 'organize') return reply(ui('无法保存更改，请刷新列表并检查名称或项目。', 'Could not save. Refresh the list and check the name or project.'), true);
        return reply(ui('操作未完成。请刷新列表，确认会话已结束、无待发消息且记录完整。', 'Action incomplete. Refresh the list and check for active turns, pending messages or changed files.'), true);
      }
    }));
    server.registerTool('replay_event', {
      description: 'Internal read-only history navigation. Never call from a model.',
      inputSchema: z.strictObject({
        section: z.enum(['recent', 'archived', 'trash']).optional(),
        action: z.enum(['list', 'open', 'location', 'model_defaults', ...eventSchema.shape.action.exclude(['sync']).options]),
        selection: selection.optional(),
        task: uuid.optional(), key: uuid.optional(), index: eventSchema.shape.index, offset: eventSchema.shape.offset, pages: eventSchema.shape.pages,
      }), annotations, _meta: appOnly,
    }, (input, extra) => withLocale(extra._meta, async () => {
      try {
        manager.checkChild();
        reader ??= import('./replay.js').then(({ Replay }) => new Replay(manager, !!editorRoot));
        const replay = await (await reader).handle(input, extra.signal);
        return { content: [{ type: 'text', text: ui('已读取协作回看数据。', 'Loaded collaboration history.') }], _meta: { replay } };
      } catch (e) {
        if (input.action === 'model_defaults') return reply(ui('读取失败，请检查模型授权和本地偏好。', 'Unable to load settings. Check model access and local preferences.'), true);
        return reply(diagnostic(e), true);
      }
    }));
  };
  return show;
}
