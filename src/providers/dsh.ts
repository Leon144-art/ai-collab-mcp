import { fileURLToPath } from 'node:url';
import { count, object, string, type Adapter } from './protocol.js';

// Bundled worker and shared chunks live beside the profile. tsc tests use source assets.
declare const __PORTABLE__: boolean;
const profile = fileURLToPath(new URL(typeof __PORTABLE__ === 'undefined'
  ? '../../src/providers/dsh-readonly.yml' : './dsh-readonly.yml', import.meta.url));
const sessionPattern = /^session-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export const invoke: Adapter['invoke'] = (task, command, input, env, capabilities) => {
  if (task.access !== 'read-only' || task.contextMode !== 'clean' || task.effort || capabilities.capabilities.length) {
    throw new Error('DSH supports clean read-only tasks without extra tools or effort overrides.');
  }
  if (task.model !== 'deepseek-official/deepseek-flash') throw new Error('No pinned DSH profile for this provider/model.');
  const args = ['headless', '--patch', profile, '--json', '--permission-mode', 'read-only', '--approval-policy', 'never'];
  if (task.resumeSessionId) {
    if (!sessionPattern.test(task.resumeSessionId)) throw new Error('Invalid DSH session ID');
    args.push('--session-id', task.resumeSessionId);
  }
  args.push('-');
  return { command, args, input, env: { ...env, DSH_PERMISSION_MODE: 'read-only' } };
};

export const parse: Adapter['parse'] = event => {
  // Ignore thinking, partial text and tool arguments. Only a terminal event supplies the answer.
  if (event.type === 'session' || event.type === 'final') {
    const sessionId = string(event.sessionId);
    if (!sessionId || !sessionPattern.test(sessionId)) return { error: 'Invalid DSH session identifier' };
    if (event.type === 'session') return { sessionId, progress: 'DSH session started' };
    const reason = object(event.reason);
    if (reason?.kind === 'error' && [reason.error, reason.failure].some(item => object(item)?.code === 'MISSING_CREDENTIAL')) {
      return { sessionId, error: 'DSH missing credentials. Configure deepseek-official in Models or set DEEPSEEK_API_KEY for the MCP server.' };
    }
    if (reason?.kind !== 'completed' || !string(event.text)?.trim()) {
      return { sessionId, error: 'DSH did not complete: ' + (string(reason?.kind) ?? 'missing terminal reason') };
    }
    return { sessionId, result: string(event.text), completed: true };
  }
  if (event.type === 'tool_call' || event.type === 'tool_result') {
    const name = string(event.tool)?.slice(0, 80);
    const id = string(event.callId);
    const running = event.type === 'tool_call';
    return {
      progress: running ? 'DSH tool: ' + (name ?? 'unknown') : 'DSH tool finished',
      tools: [{ id, name, status: running ? 'running' : event.status === 'completed' ? 'completed' : 'failed' }],
    };
  }
  if (event.type === 'status' && event.phase === 'step_end') {
    const u = object(event.usage);
    if (u && count(u.inputTokens) !== undefined && count(u.outputTokens) !== undefined) {
      return { usageReports: [{
        scope: 'last_reported_step', report_status: 'interim', input_basis: 'unknown',
        source: 'dsh.step_end.usage', input_tokens: count(u.inputTokens), output_tokens: count(u.outputTokens),
        cache_read_input_tokens: count(u.cacheReadTokens), cache_write_input_tokens: count(u.cacheWriteTokens),
        reasoning_output_tokens: count(u.reasoningTokens),
      }] };
    }
  }
  return {};
};
