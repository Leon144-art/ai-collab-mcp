import type { Settings, Task } from '../types.js';
import type { ControlDriver, ControlUpdate } from '../session-controls.js';
import { invocation } from './index.js';
import { projectVersion } from '../version.js';

export const codexInit = { clientInfo: { name: 'ai-collab', title: 'AI Collab', version: projectVersion }, capabilities: {} };

const message = (value: unknown) => JSON.stringify(value) + '\n';
export function codexConfig(task: Task) {
  const config: Record<string, unknown> = {};
  for (const [field, value] of Object.entries({ model_reasoning_effort: task.effort, model_verbosity: task.verbosity,
    model_reasoning_summary: task.reasoningSummary, model_auto_compact_token_limit: task.autoCompactTokens })) {
    if (value !== undefined) config[field] = value;
  }
  return config;
}

export function createDriver(task: Task, settings: Settings): ControlDriver {
  const sessionId = task.resumeSessionId;
  if (!sessionId) throw new Error('Missing native session ID for compaction.');
  const environment = invocation(task, settings).env;
  const config = codexConfig(task);
  let expected = 1;
  let requested = false;
  let accepted = false;
  let compactTurn: string | undefined;
  let completed = false;
  const outcome = (): ControlUpdate => accepted && completed
    ? { event: { compaction: { trigger: 'manual' } }, finish: true } : { event: {} };
  const driver: ControlDriver = {
    invocation: { command: settings.codexBin, args: ['--no-daemon', '--ask-for-approval', 'never', '--sandbox', task.access, 'app-server', '--stdio'], env: environment,
      input: message({ id: 1, method: 'initialize', params: codexInit }) },
    keepInputOpen: true,
    handle(line): ControlUpdate {
      let data;
      try { data = JSON.parse(line); } catch { return { event: {} }; }
      if (!data || typeof data !== 'object') return { event: {} };
      if (data.method && data.id !== undefined) return { event: { error: 'Unexpected approval or tool request during native compaction.' },
        send: message({ id: data.id, error: { code: -32601, message: 'Tool execution is unavailable during compaction.' } }), finish: true };
      if (expected <= 3 && data.id === expected && !data.method) {
        if (data.error) return { event: { error: String(data.error.message ?? 'Native session control failed.') }, finish: true };
        if (!Object.hasOwn(data, 'result')) return { event: {} };
        if (expected++ === 1) return { event: {}, send: message({ method: 'initialized' }) + message({ id: 2, method: 'thread/resume', params: {
          threadId: sessionId, model: task.model, cwd: task.cwd, approvalPolicy: 'never', sandbox: task.access, config, excludeTurns: true,
        } }) };
        if (expected === 3) {
          if (data.result?.thread?.id !== sessionId) return { event: { error: 'Native server resumed a different session.' }, finish: true };
          requested = true;
          return { event: { sessionId, model: data.result.model, progress: 'Compacting session' }, send: message({ id: 3, method: 'thread/compact/start', params: { threadId: sessionId } }) };
        }
        accepted = true;
        return outcome();
      }
      const params = data.params;
      if (!requested || params?.threadId !== sessionId) return { event: {} };
      if ((data.method === 'error' && !params.willRetry) || (data.method === 'turn/completed' && params.turn?.status !== 'completed')) {
        return { event: { error: String(params.error?.message ?? params.turn?.error?.message ?? 'Native compaction turn failed.') }, finish: true };
      }
      if (data.method === 'item/completed' && params.item?.type === 'contextCompaction') {
        if (typeof params.turnId !== 'string' || !params.turnId || (compactTurn && compactTurn !== params.turnId)) {
          return { event: { error: 'Invalid native compaction turn ID.' }, finish: true };
        }
        compactTurn = params.turnId;
      }
      if (data.method === 'turn/completed' && params.turn?.status === 'completed') {
        if (!compactTurn) return { event: { error: 'Native compaction ended without a contextCompaction completion event.' }, finish: true };
        if (params.turn.id !== compactTurn) return { event: { error: 'Native compaction completed a different turn.' }, finish: true };
        completed = true;
      }
      return outcome();
    },
  };
  return driver;
}
