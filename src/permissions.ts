import { z } from 'zod';
import type { Provider, Task, Access } from './types.js';
import { hasBaselineShell, taskCapabilityIds, turnPermissions } from './task-capabilities.js';
import { platformDescription } from './platforms.js';
import { approveAction, type Identity } from './local-dialog.js';
import { ui } from './locale.js';

export const permissionFields = {
  access: z.enum(['read-only', 'workspace-write']).optional(),
  capabilities: z.array(z.enum(taskCapabilityIds)).max(3).optional(),
  shell_network_domains: z.array(z.string().trim().min(1).max(253)).max(64).optional(),
  permission_scope: z.enum(['turn','session']).optional().describe('Access, tools and approval mode. Default session. Expansion requires user approval.'),
  read_paths: z.array(z.string().min(1).max(1024)).min(1).max(8).optional()
    .describe('agy only. Existing absolute files or recursive directories for this turn. With shell off, supply verified file paths for the recipient.'),
  approval_mode: z.enum(['review','deny']).optional()
    .describe('Native prompts only. review for Claude or Codex App Server scoped reads. Default deny.'),
};
export const permissionSchema = z.strictObject(permissionFields);
export type PermissionRequest = z.infer<typeof permissionSchema>;
type Input = PermissionRequest & { web?: boolean };
export type Launch = Omit<ReturnType<typeof turnPermissions>, 'resumePermissions'> &
  Pick<Task, 'access'|'approvalMode'|'readPaths'|'resumePermissions'>;
export const sessionAccess = (t: Task) => t.resumePermissions?.access ?? t.access;
export function supportsReview(provider: Provider, app?: boolean) {
  const live = platformDescription(provider).approvals?.live;
  return live === 'tool_prompts' || (live === 'app_server_read_paths' && !!app);
}

export function launchPermissions(provider: Provider, data: Input, parent: Task | undefined,
  limits: Parameters<typeof turnPermissions>[3], app?: boolean, defaultMode?: Task['approvalMode']): Launch {
  const priorAccess: Access = parent ? sessionAccess(parent) : 'read-only';
  const access = data.access ?? priorAccess;
  const mode = parent?.resumePermissions?.approvalMode ?? parent?.approvalMode ?? (defaultMode && supportsReview(provider, app) ? defaultMode : 'deny');
  const approvalMode = data.approval_mode ?? mode;
  if (provider === 'dsh' && access !== 'read-only') throw Error('DSH is read-only.');
  if (approvalMode === 'review' && !supportsReview(provider, app)) throw Error('Live review is unavailable on this transport.');
  if (data.read_paths && !platformDescription(provider).approvals?.preflight_read_paths) throw Error('read_paths requires Antigravity.');
  const tools = turnPermissions(provider, data, parent, limits);
  const launch: Launch = { ...tools, access, ...(approvalMode === 'review' ? { approvalMode } : {}) };
  if (data.permission_scope === 'turn') {
    const baseline = turnPermissions(provider, {}, parent, limits);
    launch.resumePermissions = { capabilities: baseline.capabilities, shellNetworkDomains: baseline.shellNetworkDomains,
      access: priorAccess, approvalMode: mode };
  }
  return launch;
}

export function expansion(target: Identity, next: Launch, parent?: Task) {
  const baseline = parent?.resumePermissions ?? parent;
  const before = baseline?.capabilities ?? (parent ? [] : turnPermissions(target.provider, {}).capabilities);
  const extra = new Set<string>();
  if (!parent && target.contextMode === 'native') extra.add('native_context');
  if (next.access === 'workspace-write' && (!parent || sessionAccess(parent) !== next.access)) extra.add('workspace-write');
  const priorMode = parent?.resumePermissions?.approvalMode ?? parent?.approvalMode;
  if (target.provider === 'claude' && !next.approvalMode && ((priorMode === 'review' && (next.capabilities.length || next.access === 'workspace-write')) ||
    (next.access === 'workspace-write' && (!parent || sessionAccess(parent) !== 'workspace-write'))))
    extra.add(ui('启用的附加工具及允许的编辑可直接执行', 'Enabled optional tools and permitted edits can run without prompts'));
  for (const tools of [next, next.resumePermissions]) {
    if (!tools) continue;
    for (const id of tools.capabilities)
      if (!before.includes(id) && !(id === 'shell' && hasBaselineShell(target.provider))) extra.add(id);
    for (const d of tools.shellNetworkDomains) if (!baseline?.shellNetworkDomains?.includes(d)) extra.add('shell → ' + d);
  }
  if (!extra.size && !next.readPaths) return;
  return [...extra];
}

export function permissionMessage(extra: string[], next: Launch, scope: PermissionRequest['permission_scope']) {
  const lines: string[] = [];
  for (const label of extra) {
    if (label === 'native_context') {
      lines.push(ui('会话 · 原生上下文（可能运行外部工具）', 'Session · Native context (may run external tools)'));
      continue;
    }
    const web = label === 'web_search' || label === 'web_fetch';
    const temporary = scope === 'turn' || (web && next.resumePermissions && !next.resumePermissions.capabilities.includes(label));
    const prefix = temporary ? ui('本轮', 'This turn') : ui('会话', 'Session');
    const name = label === 'workspace-write' ? ui('允许工作区写入', 'Workspace writes') : label;
    lines.push(prefix + ' · ' + name);
  }
  for (const t of next.readPaths ?? []) lines.push((t.directory ? ui('本轮递归读取目录 ', 'Read directory recursively this turn ')
    : ui('本轮读取文件 ', 'Read file this turn ')) + t.path);
  return lines.join('\n');
}

export function cardDetails(target: Identity, extra: string[], next: Launch, scope: PermissionRequest['permission_scope']) {
  return { recipient: target.provider + ' / ' + target.model, cwd: target.cwd, paths: next.readPaths,
    text: permissionMessage(extra, { ...next, readPaths: undefined }, scope) };
}

export async function approvePermissions(target: Identity, extra: string[], next: Launch, scope: PermissionRequest['permission_scope'], signal?: AbortSignal) {
  const message = permissionMessage(extra, next, scope);
  if (!await approveAction(target, message, signal))
    throw Error(ui('未确认扩大权限，未启动任务。','Permission change declined or confirmation unavailable. No task started.'));
}
