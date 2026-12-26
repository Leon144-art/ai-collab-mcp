import { canPrompt, type Access, type Task, type ToolUpdate, type UsageReport } from '../types.js';
import { count, object, string, usage, type Adapter } from './protocol.js';

export function claudeTaskTools(task: Pick<Task, 'access' | 'capabilities'>) {
  const tools = ['Read', 'Glob', 'Grep'];
  if (task.access === 'workspace-write') tools.push('Edit', 'Write');
  for (const capability of task.capabilities ?? []) tools.push({ web_search: 'WebSearch', web_fetch: 'WebFetch', shell: 'Bash' }[capability]);
  return tools;
}

function claudeShellSettings(access: Access, cwd: string, domains: string[]) {
  return { sandbox: {
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
    excludedCommands: [],
    // Native Bash writes its cwd marker after every command; denying all writes falsely fails successful commands.
    filesystem: { disabled: false, ...(access === 'read-only' ? { denyWrite: [cwd] } : {}) },
    network: { strictAllowlist: true, allowedDomains: domains, deniedDomains: domains.length ? [] : ['*'], allowAllUnixSockets: false, allowLocalBinding: false },
  } };
}

export const invoke: Adapter['invoke'] = (task, command, input, env, capabilities) => {
  // Nested print-mode Claude is intentional here; the MCP child marker blocks recursive delegation.
  delete env.CLAUDECODE;
  const tools = claudeTaskTools(task);
  const review = canPrompt(task.approvalMode) && !task.operation;
  const args = ['--print', '--verbose', '--output-format', 'stream-json', '--restricted',
    '--permission-mode', review ? (task.approvalMode === 'auto' ? 'auto' : 'default') : task.access === 'read-only' ? 'dontAsk' : 'acceptEdits',
    '--tools', tools.join(','), '--permission-prompts', review ? 'host' : 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands'];
  if (review) args.push('--input-format', 'stream-json', '--permission-prompt-tool', 'stdio');
  if (task.contextMode === 'clean') args.push('--safe-mode');
  const additionalTools = tools.filter(tool => ['WebSearch', 'WebFetch', 'Bash'].includes(tool));
  if (!review && additionalTools.length) args.push('--allowedTools', additionalTools.join(','));
  if (task.model) args.push('--model', task.model);
  if (task.sessionName && !task.resumeSessionId && task.sessionPolicy !== 'single-use') args.push('--name', task.sessionName);
  if (task.effort) {
    args.push('--effort', task.effort);
    // This variable outranks CLI/settings effort in Claude; explicitly requested effort must win.
    env.CLAUDE_CODE_EFFORT_LEVEL = task.effort;
  }
  if (task.autoCompactTokens !== undefined) args.push('--autocompact', String(task.autoCompactTokens));
  const nativeSettings = { ...task.modelSnapshot?.claudeSettings,
    ...(capabilities.capabilities.includes('shell') ? claudeShellSettings(task.access, task.cwd, capabilities.shellNetworkDomains) : {}) };
  if (Object.keys(nativeSettings).length) args.push('--settings', JSON.stringify(nativeSettings));
  if (task.sessionPolicy === 'single-use') args.push('--no-session-persistence');
  if (task.resumeSessionId) args.push('--resume', task.resumeSessionId);
  return { command, args, input, env };
};

function toolParts(content: unknown, results: boolean) {
  const tools: ToolUpdate[] = [];
  if (!Array.isArray(content)) return tools;
  for (const part of content) {
    const block = object(part);
    const type = string(block?.type);
    if (!block || !type) continue;
    if (!results && (type === 'tool_use' || type === 'server_tool_use')) {
      tools.push({ name: string(block.name), id: string(block.id), input: block.input, status: 'running' });
    } else if ((type === 'tool_result' || type.endsWith('_tool_result')) && string(block.tool_use_id)) {
      tools.push({ id: string(block.tool_use_id), output: block.content, status: block.is_error ? 'failed' : 'completed' });
    }
  }
  return tools;
}

export const parse: Adapter['parse'] = event => {
  if (event.type === 'system' && event.subtype === 'compact_boundary') {
    const metadata = object(event.compact_metadata);
    if (metadata?.trigger === 'manual' || metadata?.trigger === 'auto') return { compaction: { trigger: metadata.trigger, pre_tokens: count(metadata.pre_tokens) } };
  }
  if (event.type === 'system' && event.subtype === 'init') return { sessionId: string(event.session_id), model: string(event.model), progress: 'Session started' };
  if (event.type === 'result') {
    const result = string(event.result);
    const errors = Array.isArray(event.errors) ? event.errors.filter(value => typeof value === 'string').join('; ') : '';
    const reports: UsageReport[] = [];
    const mainLoop = usage(event.usage, { source: 'claude.result.usage', scope: 'turn_main_loop', report_status: 'final', input_basis: 'excludes_cache' });
    if (mainLoop) reports.push(mainLoop);
    const models = object(event.modelUsage);
    if (models) for (const [model, value] of Object.entries(models)) {
      const report = usage(value, { source: 'claude.result.modelUsage', scope: 'session', report_status: 'final', input_basis: 'excludes_cache' }, model, true);
      if (report) reports.push(report);
    }
    return {
      ...(!event.is_error ? { completed: true as const } : {}),
      sessionId: string(event.session_id),
      result,
      error: event.is_error ? (errors || result || string(event.subtype) || 'Claude failed') : undefined,
      ...(reports.length ? { usageReports: reports } : {}),
    };
  }
  if (event.type === 'user') {
    const tools = toolParts(object(event.message)?.content, true);
    return tools.length ? { tools } : {};
  }
  if (event.type === 'assistant') {
    const message = object(event.message);
    const report = usage(message?.usage, { source: 'claude.assistant.message.usage', scope: 'last_reported_step', report_status: 'interim', input_basis: 'excludes_cache' }, string(message?.model));
    const tools = toolParts(message?.content, false);
    return {
      ...(string(message?.model) ? { model: string(message?.model) } : {}),
      ...(tools.length ? { progress: 'Using tools', tools } : {}),
      ...(report ? { usageReports: [report] } : {}),
    };
  }
  return {};
};
