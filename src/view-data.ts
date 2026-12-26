import { ui } from './locale.js';
import { messageText, toolIssue } from './harness.js';
import { active, type Task, type ToolRecord } from './types.js';

// Project only event data the bridge already kept. Never stat a reported
// path or interpret shell strings, search results or model prose as reads.
const fileTools = new Map([
  ['read', () => ui('读取', 'Read')], ['read_file', () => ui('读取', 'Read')], ['view_file', () => ui('读取', 'Read')],
  ['edit', () => ui('编辑', 'Edit')], ['multiedit', () => ui('编辑', 'Edit')], ['replace_file_content', () => ui('编辑', 'Edit')],
  ['multi_replace_file_content', () => ui('编辑', 'Edit')], ['write', () => ui('写入', 'Write')], ['write_to_file', () => ui('写入', 'Write')],
  ['write_file', () => ui('写入', 'Write')], ['file_change', () => ui('变更', 'Change')],
]);

function paths(event: ToolRecord, name: string) {
  if (!event.input) return [];
  let value: unknown;
  try { value = JSON.parse(event.input); } catch { return []; }
  const changes = name === 'file_change' && Array.isArray(value) ? value : [value];
  const list: string[] = [];
  for (const change of changes) {
    if (!change || typeof change !== 'object') continue;
    const path = change.file_path ?? change.path ?? change.Path ?? change.AbsolutePath ?? change.TargetFile ?? change.absolute_path;
    if (typeof path === 'string' && path.trim() && path.length <= 4096 && !/[\p{Cc}\p{Bidi_Control}]|\[已隐藏\]/u.test(path)) list.push(path);
  }
  return list;
}

export function fileActivity(tools: ToolRecord[] = []) {
  const entries = [];
  for (const event of tools) {
    const name = event.name.toLowerCase();
    const action = fileTools.get(name)?.();
    if (!action) continue;
    for (const path of paths(event, name)) {
      if (entries.length === 128) return { entries, limited: true };
      entries.push({ action, path, tool: event.name, status: event.status, atMs: event.atMs });
    }
  }
  return { entries, limited: false };
}

export function traceSummary(task: Task) {
  const trace = task.trace;
  return {
    lazy: true, source: trace?.source ?? (active(task.status) ? 'pending' : 'legacy'),
    toolsRecorded: trace?.toolsRecorded, count: trace?.tools?.length ?? 0,
    omitted: trace?.omitted, details: !!task.captureDetails,
  };
}

export function failureLabel(event: ToolRecord) {
  if (event.status !== 'failed') return;
  switch (event.issue ?? toolIssue(event.output)) {
    case 'missing': return ui('路径不存在', 'Path not found');
    case 'directory': return ui('目标是目录', 'Is a directory');
    case 'denied': return ui('权限被拒', 'Permission denied');
  }
}

export function inspectTurn(task: Task, part: string) {
  const trace = task.trace;
  if (part === 'files') return fileActivity(trace?.tools);
  if (part === 'tools') return { tools: (trace?.tools ?? []).map(event => {
    const reason = failureLabel(event);
    return reason ? { ...event, reason } : event;
  }) };
  if (part !== 'request') throw new Error('Unknown section.');
  if (!trace) return { context: task.context };
  const { heading, injection, input, command, args } = trace;
  return { heading, injection, input: input ?? messageText(task, trace), context: task.context, command, args };
}
