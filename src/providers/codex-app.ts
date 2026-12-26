import { randomUUID } from 'node:crypto';
import type { ControlDriver, ControlUpdate } from '../session-controls.js';
import type { Invocation, Task } from '../types.js';
import { toolCall } from './codex.js';
import { codexConfig } from './session-codex.js';
import { rpc, sidebar } from './codex-sidebar.js';
import { usage } from './protocol.js';

const empty: ControlUpdate = { event: {} };
const input = (text: string) => [{ type: 'text', text }];
const toolTypes: Record<string, string> = {
  commandExecution: 'command_execution', fileChange: 'file_change', webSearch: 'web_search',
  mcpToolCall: 'mcp_tool_call', dynamicToolCall: 'dynamic_tool_call',
};

// One stdio process owns one turn. History belongs to Codex and is never fetched on resume.
export function createAppDriver(task: Task, cli: Invocation, stateDir: string): ControlDriver {
  const init = rpc('init', 'initialize', { clientInfo: { name: 'ai-collab', title: 'AI Collab', version: '0.1.0' }, capabilities: {} });
  let threadId: string | undefined;
  let turnId: string | undefined;
  let setup: ReturnType<typeof sidebar> | undefined;
  let stage: 'init' | 'open' | 'sidebar' | 'start' | 'running' | 'done' = 'init';
  let pending: { id: string; reply: (ok: boolean) => void } | undefined;
  function finish(error?: string): ControlUpdate {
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
    close() { setup?.close(); pending?.reply(false); pending = undefined; },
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
      if (method && id !== undefined) {
        // Never approve an interactive tool or permission request on behalf of a user.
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
          config.web_search = task.capabilities?.includes('web_search') ? 'live' : 'disabled';
          return { event: {}, send: '{"method":"initialized"}\n' + rpc('open', task.resumeSessionId ? 'thread/resume' : 'thread/start', {
            ...(task.resumeSessionId ? { threadId: task.resumeSessionId, excludeTurns: true } : { ephemeral: false }),
            model: task.model, cwd: task.cwd, approvalPolicy: 'never', sandbox: task.access, config,
          }) };
        }
        if (stage === 'open') {
          threadId = result.thread?.id;
          if (typeof threadId !== 'string' || !threadId || typeof result.model !== 'string' || !result.model) {
            return finish('App Server did not confirm the native session and model.');
          }
          if (result.approvalPolicy !== 'never' || result.sandbox?.type !== (task.access === 'read-only' ? 'readOnly' : 'workspaceWrite')) {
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
