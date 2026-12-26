import { object, string, usage, type Adapter } from './protocol.js';
import type { ToolUpdate } from '../types.js';

export const invoke: Adapter['invoke'] = (task, command, input, env, capabilities) => {
  const args = ['--no-daemon', '--ask-for-approval', task.appServer && (task.approvalMode === 'review' || task.approvalMode === 'auto') && !task.operation ? 'on-request' : 'never', '--sandbox', task.access,
    '--cd', task.cwd];
  const search = capabilities.capabilities.includes('web_search');
  if (task.appServer && !task.operation) {
    if (task.contextMode !== 'native' || task.sessionPolicy !== 'resumable') throw new Error('App Server requires a resumable native session.');
    args.push('-c', search ? 'web_search="live"' : 'web_search="disabled"', 'app-server', '--stdio');
    return { command, args, input, env };
  }
  if (search) args.push('--search');
  args.push('exec', '--json', '--skip-git-repo-check');
  if (!search) args.push('-c', 'web_search="disabled"');
  if (task.contextMode === 'clean') args.push('--ignore-user-config', '--ignore-rules',
    '-c', `projects.${JSON.stringify(task.cwd)}.trust_level="untrusted"`,
    '-c', 'project_doc_max_bytes=0', '-c', 'memories.use_memories=false',
    '-c', 'memories.generate_memories=false');
  if (task.model) args.push('--model', task.model);
  if (task.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(task.effort)}`);
  if (task.verbosity) args.push('-c', `model_verbosity=${JSON.stringify(task.verbosity)}`);
  if (task.reasoningSummary) args.push('-c', `model_reasoning_summary=${JSON.stringify(task.reasoningSummary)}`);
  if (task.autoCompactTokens !== undefined) args.push('-c', `model_auto_compact_token_limit=${task.autoCompactTokens}`);
  if (task.sessionPolicy === 'single-use') args.push('--ephemeral');
  if (task.resumeSessionId) args.push('resume', task.resumeSessionId, '-');
  else args.push('-');
  return { command, args, input, env };
};

export function toolCall(item: Record<string, unknown>, done: boolean): ToolUpdate | undefined {
  const id = string(item.id);
  const status = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)
    ? 'failed' as const : done ? 'completed' as const : 'running' as const;
  switch (item.type) {
    case 'command_execution':
      return { id, name: item.type, status, input: item.command, output: item.aggregated_output };
    case 'file_change':
      return { id, name: item.type, status, input: item.changes };
    case 'web_search':
      return { id, name: item.type, status, input: item.query ?? item.action };
    case 'mcp_tool_call':
    case 'dynamic_tool_call':
      return { id, name: [string(item.server), string(item.tool)].filter(Boolean).join('.') || item.type,
        status, input: item.arguments, output: item.error ?? item.result };
  }
}

export const parse: Adapter['parse'] = event => {
  const item = object(event.item);
  if (event.type === 'thread.started') return { sessionId: string(event.thread_id), progress: 'Session started' };
  if (event.type === 'item.completed' && item?.type === 'agent_message') return { result: string(item.text) };
  if (item && (event.type === 'item.started' || event.type === 'item.completed' || event.type === 'item.updated')) {
    const tool = toolCall(item, event.type === 'item.completed');
    if (tool) return { tools: [tool], ...(event.type === 'item.started' ? { progress: `Running: ${tool.name}` } : {}) };
  }
  if (event.type === 'turn.completed') {
    const report = usage(event.usage, { source: 'codex.turn.completed.usage', scope: 'session', report_status: 'final', input_basis: 'includes_cache' });
    return { completed: true, ...(report ? { usageReports: [report] } : {}) };
  }
  if (event.type === 'turn.failed') return { error: string(object(event.error)?.message) ?? 'Codex turn failed' };
  // Codex may report a recoverable transport error and then finish successfully.
  // A failed turn or nonzero process exit determines failure, not a transient event.
  if (event.type === 'error') return { progress: 'Provider reported a connection or execution error' };
  if (event.type === 'item.started') return { progress: `Running: ${string(item?.type) ?? 'item'}` };
  return {};
};
