import { count, object, string, usage, type Adapter } from './protocol.js';
import { claudeShellSettings, claudeTaskTools } from '../task-capabilities.js';
import type { UsageReport } from '../types.js';

export const invoke: Adapter['invoke'] = (task, command, input, env, capabilities) => {
  // Nested print-mode Claude is intentional here; the MCP child marker blocks recursive delegation.
  delete env.CLAUDECODE;
  const tools = claudeTaskTools(task);
  const args = ['--print', '--verbose', '--output-format', 'stream-json', '--restricted',
    '--permission-mode', task.access === 'read-only' ? 'dontAsk' : 'acceptEdits',
    '--tools', tools.join(','), '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--disable-slash-commands'];
  if (task.contextMode === 'clean') args.push('--safe-mode');
  const additionalTools = tools.filter(tool => ['WebSearch', 'WebFetch', 'Bash'].includes(tool));
  if (additionalTools.length) args.push('--allowedTools', additionalTools.join(','));
  if (task.model) args.push('--model', task.model);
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
  if (event.type === 'assistant') {
    const message = object(event.message);
    const report = usage(message?.usage, { source: 'claude.assistant.message.usage', scope: 'last_reported_step', report_status: 'interim', input_basis: 'excludes_cache' }, string(message?.model));
    const content: unknown = message?.content;
    const usingTools = Array.isArray(content) && content.some(part => object(part)?.type === 'tool_use');
    return {
      ...(string(message?.model) ? { model: string(message?.model) } : {}),
      ...(usingTools ? { progress: 'Using tools' } : {}),
      ...(report ? { usageReports: [report] } : {}),
    };
  }
  return {};
};
