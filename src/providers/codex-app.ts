import { randomUUID } from 'node:crypto';
import type { ControlDriver, ControlUpdate } from '../session-controls.js';
import type { Invocation, Task } from '../types.js';
import { toolCall } from './codex.js';
import { codexConfig, codexInit } from './session-codex.js';
import { rpc, sidebar } from './codex-sidebar.js';
import { reviewer, type Confirm } from './review.js';
import { ui } from '../locale.js';
import { usage, object } from './protocol.js';

const empty: ControlUpdate = { event: {} };
const input = (text: string) => [{ type: 'text', text }];
const toolTypes: Record<string, string> = {
  commandExecution: 'command_execution', fileChange: 'file_change', webSearch: 'web_search',
  mcpToolCall: 'mcp_tool_call', dynamicToolCall: 'dynamic_tool_call',
};

// One stdio process owns one turn. History belongs to Codex and is never fetched on resume.
export function createAppDriver(task: Task, cli: Invocation, stateDir: string, ask?: Confirm): ControlDriver {
  const review = task.approvalMode === 'review' ? reviewer(task, ask) : undefined;
  const auto = task.approvalMode === 'auto';
  if (auto && task.access !== 'workspace-write') throw Error('Codex Auto requires explicit workspace write access.');
  const approvalsReviewer = auto ? 'auto_review' : review ? 'user' : undefined;
  const approvalPolicy = approvalsReviewer ? 'on-request' : 'never';
  const init = rpc('init', 'initialize', codexInit);
  let threadId: string | undefined;
  let turnId: string | undefined;
  let setup: ReturnType<typeof sidebar> | undefined;
  let stage: 'init' | 'open' | 'sidebar' | 'start' | 'running' | 'done' = 'init';
  let pending: { id: string; reply: (ok: boolean) => void } | undefined;
  function finish(error?: string): ControlUpdate {
    review?.cancel();
    stage = 'done';
    pending?.reply(false);
    pending = undefined;
    return { event: error ? { error } : { completed: true }, finish: true };
  }
  function start(): string {
    stage = 'start';
    return rpc('start', 'turn/start', {
      threadId, input: input(cli.input), effort: task.effort, summary: task.reasoningSummary,
    });
  }
  return {
    invocation: { ...cli, input: init }, keepInputOpen: true,
    close() { review?.cancel(); setup?.close(); pending?.reply(false); pending = undefined; },
    steer(text, reply) {
      if (stage !== 'running' || pending || !turnId) throw new Error('当前轮已结束或仍有插话待确认。');
      const id = randomUUID();
      pending = { id, reply };
      return rpc(id, 'turn/steer', { threadId, expectedTurnId: turnId, clientUserMessageId: id, input: input(text) });
    },
    handle(line): ControlUpdate {
      if (stage === 'done') return empty;
      let data;
      try { data = JSON.parse(line); } catch { return empty; }
      if (!data || typeof data !== 'object') return empty;
      const { method, params: p, id, result, error } = data;
      if (method === 'serverRequest/resolved' && p?.threadId === threadId) review?.cancel(p.requestId);
      if (method && id !== undefined) {
        if (review && stage === 'running' && p?.threadId === threadId && p.turnId === turnId && p.itemId) {
          if (method === 'item/permissions/requestApproval') return scopedRead(p, review, id);
          if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval')
            return { event: {}, send: JSON.stringify({ id, result: { decision: 'decline' } }) + '\n' };
        }
        return { event: {}, send: JSON.stringify({ id, error: { code: -32601, message: 'Interactive requests are unavailable.' } }) + '\n' };
      }
      if (!method) {
        if (pending && id === pending.id) {
          pending.reply(!error && result?.turnId === turnId);
          pending = undefined;
          return empty;
        }
        if (stage === 'sidebar') {
          setup?.accept(id, error ? undefined : result);
          return empty;
        }
        if (id !== stage) return empty;
        if (error || !result) return finish(String(error?.message ?? 'Invalid App Server response.'));
        if (stage === 'init') {
          stage = 'open';
          const config = codexConfig(task);
          if (approvalsReviewer) config['features.request_permissions_tool'] = true;
          config.web_search = task.capabilities?.includes('web_search') ? 'live' : 'disabled';
          return { event: {}, send: '{"method":"initialized"}\n' + rpc('open', task.resumeSessionId ? 'thread/resume' : 'thread/start', {
            ...(task.resumeSessionId ? { threadId: task.resumeSessionId, excludeTurns: true } : { ephemeral: false }),
            model: task.model, cwd: task.cwd, approvalPolicy, approvalsReviewer, sandbox: task.access, config,
          }) };
        }
        if (stage === 'open') {
          threadId = result.thread?.id;
          if (typeof threadId !== 'string' || !threadId || typeof result.model !== 'string' || !result.model) {
            return finish('App Server did not confirm the native session and model.');
          }
          if (result.approvalPolicy !== approvalPolicy || (approvalsReviewer && result.approvalsReviewer !== approvalsReviewer)
              || (auto && result.sandbox?.networkAccess === true) || result.sandbox?.type !== (task.access === 'read-only' ? 'readOnly' : 'workspaceWrite')) {
            return finish('App Server did not confirm the requested sandbox and approval policy.');
          }
          // The worker validates both identifiers and the live model policy before writing send.
          const event = { sessionId: threadId, model: result.model, progress: 'Session started' };
          if (task.resumeSessionId) return { event, send: start() };
          stage = 'sidebar';
          setup = sidebar(task, threadId, result.model, stateDir);
          return { event, prepare: async write => {
            await setup!.apply(write);
            setup = undefined;
            return start();
          } };
        }
        if (stage === 'start') {
          turnId = result.turn?.id;
          if (typeof turnId !== 'string' || !turnId) return finish('Missing native turn ID.');
          stage = 'running';
          return { event: { progress: 'Generating' }, ready: true };
        }
        return empty;
      }
      if (stage !== 'running' || !p || p.threadId !== threadId || (p.turnId ?? p.turn?.id) !== turnId) return empty;
      if (method === 'turn/completed' && p.turn?.id === turnId) return p.turn.status === 'completed' ? finish()
        : finish(String(p.turn.error?.message ?? 'Native turn did not complete.'));
      if (method === 'error' && !p.willRetry) return finish(String(p.error?.message ?? 'App Server failed.'));
      if (auto && (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed')) {
        if (typeof p.reviewId !== 'string' || !p.reviewId) return empty;
        const done = method.endsWith('/completed');
        const status = !done ? 'running' : p.review?.status === 'approved' ? 'completed' : 'failed';
        // The related tool has its own record. Do not duplicate its raw arguments or stdin.
        return { event: { tools: [{ id: 'auto-review:' + p.reviewId, name: 'codex_auto_review', status,
          input: p.action?.type, output: done ? p.review : undefined }] } };
      }
      if (method === 'model/rerouted') return { event: { model: p.toModel } };
      if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') return { event: { answerDelta: p.delta } };
      if (method === 'thread/tokenUsage/updated') {
        const t = p.tokenUsage?.total;
        const report = t && usage({ input_tokens: t.inputTokens, cached_input_tokens: t.cachedInputTokens,
          output_tokens: t.outputTokens, reasoning_output_tokens: t.reasoningOutputTokens },
          { source: 'codex.thread.tokenUsage.total', scope: 'session', report_status: 'final', input_basis: 'includes_cache' });
        if (report) return { event: { usageReports: [report] } };
      }
      if (method !== 'item/started' && method !== 'item/completed') return empty;
      const item = p.item;
      const done = method === 'item/completed';
      if (item?.type === 'agentMessage' && done && item.phase !== 'commentary' && typeof item.text === 'string') {
        return { event: { result: item.text } };
      }
      if (!item || !Object.hasOwn(toolTypes, item.type)) return empty;
      const tool = toolCall({ ...item, type: toolTypes[item.type], aggregated_output: item.aggregatedOutput, exit_code: item.exitCode }, done);
      return tool ? { event: { tools: [tool], ...(!done ? { progress: 'Running: ' + tool.name } : {}) } } : empty;
    },
  };
}

// Never accept an opaque sandbox escape, session grant, network request or command.
// Rebuild a read-only response from explicit paths rather than echoing the request.
type ReadRequest = {
  environmentId?: string;
  permissions?: { network?: unknown; fileSystem?: { read?: unknown[]; write?: unknown[]; entries?: unknown[]; globScanMaxDepth?: number } };
};
function scopedRead(p: ReadRequest, review: ReturnType<typeof reviewer>, id: string | number): ControlUpdate {
  const profile = p.permissions;
  const files = profile?.fileSystem;
  const reply = (allow: boolean) => JSON.stringify({ id, result: { scope: 'turn', permissions: allow ? { fileSystem: fileGrant } : {} } }) + '\n';
  const deny = () => ({ event: {}, send: reply(false) });
  if (!profile || !files || profile.network || (p.environmentId != null && p.environmentId !== 'local') || Object.keys(profile).some(k => !['fileSystem','network'].includes(k))
    || Object.keys(files).some(k => !['read','entries','write','globScanMaxDepth'].includes(k))
    || (files.write != null && (!Array.isArray(files.write) || files.write.length)) || files.globScanMaxDepth != null
    || (files.entries != null && !Array.isArray(files.entries)) || (files.read != null && !Array.isArray(files.read))) return deny();
  const entries = files.entries?.length;
  const source = entries ? files.entries : files.read;
  if (!Array.isArray(source) || !source.length || source.length > 8) return deny();
  const paths: string[] = [];
  for (const item of source) {
    const entry = object(item);
    const ref = object(entry?.path);
    const path = entries ? (entry?.access === 'read' && ref?.type === 'path' && ref.path) : item;
    if (typeof path !== 'string' || path.length > 1024) return deny();
    paths.push(path);
  }
  // 0.172 reports both the legacy array and the structured entries for local reads.
  if (entries && files.read && (files.read.length !== paths.length || files.read.some((path,i) => path !== paths[i]))) return deny();
  const fileGrant = entries ? { entries: paths.map(path => ({ access: 'read', path: { type: 'path', path } })) } : { read: paths };
  let targets: Task['readPaths'];
  return review.request(id, async () => {
    const { readTargets } = await import('../local-dialog.js');
    targets = await readTargets(paths);
    if (targets.length !== paths.length || targets.some((t, i) => t.path !== paths[i])) return '';
    return targets.map(t => (t.directory ? ui('本轮递归读取目录 ', 'Read directory recursively this turn ') : ui('本轮读取文件 ', 'Read file this turn ')) + t.path).join('\n');
  }, reply, async () => (await import('../local-dialog.js')).verifyTargets(targets!));
}
