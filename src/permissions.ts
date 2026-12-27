import { z } from 'zod';
import { canPrompt, type Provider, type Task, type Access } from './types.js';
import { hasBaselineShell, reviewsOutsideSandbox, taskCapabilityIds, turnPermissions } from './task-capabilities.js';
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
  approval_mode: z.enum(['review','auto','deny']).optional()
    .describe('New supported sessions default to review (agy via ACP). Resumes inherit. Auto needs consent. Codex App Server and agy Auto with Shell may approve writes and network outside the sandbox.'),
};
export const permissionSchema = z.strictObject(permissionFields);
export type PermissionRequest = z.infer<typeof permissionSchema>;
type Input = PermissionRequest & { web?: boolean };
export type Launch = Omit<ReturnType<typeof turnPermissions>, 'resumePermissions'> &
  Pick<Task, 'access'|'approvalMode'|'readPaths'|'resumePermissions'|'agyAcp'>;
export const sessionAccess = (t: Task) => t.resumePermissions?.access ?? t.access;
export function approvalOptions(provider: Provider, app?: boolean, acp?: boolean) {
  const native = platformDescription(provider).approvals;
  if (!native?.live || (native.live === 'app_server_read_paths' && !app) || (native.live === 'acp' && !acp)) return;
  return native;
}

export function launchPermissions(provider: Provider, data: Input, parent: Task | undefined,
  limits: (Parameters<typeof turnPermissions>[3] & { workspace_write?: boolean }) | undefined, app?: boolean, defaultMode: 'review' | 'deny' = 'review',
  defaults?: Parameters<typeof turnPermissions>[4]): Launch {
  const priorAccess: Access = parent ? sessionAccess(parent) : 'read-only';
  const access = data.access ?? priorAccess;
  const options = approvalOptions(provider, app, !parent || parent.agyAcp);
  // An omitted mode on a stored turn means deny, including sessions created before review existed.
  const mode = parent ? parent.resumePermissions?.approvalMode ?? parent.approvalMode ?? 'deny'
    : options ? defaultMode : 'deny';
  const approvalMode = data.approval_mode ?? mode;
  if (provider === 'dsh' && access !== 'read-only') throw Error('DSH is read-only.');
  if (approvalMode !== 'deny' && !options) throw Error(provider === 'antigravity'
    ? 'Live review is unavailable on an existing headless session. Start a new agy task with review or auto for ACP.'
    : 'Live review is unavailable on this transport.');
  if (approvalMode === 'auto' && !options?.auto) throw Error('Native auto-review is unavailable on this transport.');
  if (data.read_paths && !platformDescription(provider).approvals?.preflight_read_paths) throw Error('read_paths requires Antigravity.');
  const tools = turnPermissions(provider, data, parent, limits, defaults);
  if (limits && reviewsOutsideSandbox(provider, approvalMode, tools.capabilities)) {
    if (limits.workspace_write === false) throw Error('Native Auto may grant writes. Use review under this workspace_write policy.');
    if (limits.web_tools === false) throw Error('Native Auto may grant network access. Use review under this web_tools policy.');
  }
  const launch: Launch = { ...tools, access, ...(approvalMode !== 'deny' ? { approvalMode } : {}) };
  if (data.permission_scope === 'turn') {
    const baseline = turnPermissions(provider, {}, parent, limits, defaults);
    launch.resumePermissions = { capabilities: baseline.capabilities, shellNetworkDomains: baseline.shellNetworkDomains,
      access: priorAccess, approvalMode: mode };
  }
  // A headless session cannot switch to ACP after a one-turn deny expires.
  if (parent?.agyAcp || (options?.live === 'acp' &&
      (approvalMode !== 'deny' || launch.resumePermissions?.approvalMode === 'review'))) launch.agyAcp = true;
  return launch;
}

export function expansion(target: Identity, next: Launch, parent?: Task, modelTools?: Task['capabilities']) {
  const baseline = parent?.resumePermissions ?? parent;
  // A model preference can narrow the automatic web baseline, never grant Shell.
  const before = baseline?.capabilities ?? (parent ? [] : turnPermissions(target.provider, {}).capabilities
    .filter(id => !modelTools || modelTools.includes(id)));
  const extra = new Set<string>();
  if (!parent && target.contextMode === 'native') extra.add('native_context');
  if (next.access === 'workspace-write' && (!parent || sessionAccess(parent) !== next.access)) extra.add('workspace-write');
  const priorMode = parent?.resumePermissions?.approvalMode ?? parent?.approvalMode;
  if (next.approvalMode === 'auto' && priorMode !== 'auto') extra.add('auto_review');
  if (!next.approvalMode) {
    const directEdits = next.access === 'workspace-write' && (canPrompt(priorMode) || !parent || sessionAccess(parent) !== next.access);
    if (target.provider === 'claude' && (directEdits || (canPrompt(priorMode) && next.capabilities.length)))
      extra.add('direct_tools');
    if (next.agyAcp && directEdits) extra.add('direct_edits');
  }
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
    const later = next.resumePermissions;
    const temporary = (scope === 'turn' && !later?.capabilities.some(id => id === label)) || (later && (
      label === 'workspace-write' ? later.access === 'read-only' :
      label === 'auto_review' ? later.approvalMode !== undefined && later.approvalMode !== 'auto' :
      label === 'direct_edits' || label === 'direct_tools' ? canPrompt(later.approvalMode) :
      label.startsWith('shell → ') ? !later.shellNetworkDomains.includes(label.slice('shell → '.length)) :
      !later.capabilities.some(id => id === label)));
    const prefix = temporary ? ui('本轮', 'This turn') : ui('会话', 'Session');
    const name = label === 'workspace-write' ? ui('允许工作区写入', 'Workspace writes')
      : label === 'auto_review' ? ui('原生自动审查', 'Native auto-review')
      : label === 'direct_tools' ? ui('启用的附加工具及允许的编辑可直接执行', 'Enabled optional tools and permitted edits can run without prompts')
      : label === 'direct_edits' ? ui('允许的工作区编辑可直接执行', 'Permitted workspace edits can run without prompts') : label;
    lines.push(prefix + ' · ' + name);
  }
  for (const t of next.readPaths ?? []) lines.push((t.directory ? ui('本轮递归读取目录 ', 'Read directory recursively this turn ')
    : ui('本轮读取文件 ', 'Read file this turn ')) + t.path);
  return lines.join('\n');
}

// Only describe changed or newly delegated authority. A path-only request
// stays compact, even if the session already has write access.
function warningFor(target: Identity, extra: string[], next: Launch) {
  const auto = extra.includes('auto_review');
  const delegated = reviewsOutsideSandbox(target.provider, next.approvalMode, next.capabilities);
  const onlineShell = target.provider === 'antigravity' && (extra.includes('shell') || extra.includes('web_fetch')) &&
    [next, next.resumePermissions].some(tools => tools?.capabilities.includes('shell') && tools.capabilities.includes('web_fetch'));
  const network = extra.some(item => item.startsWith('shell → '));
  const writable = next.access === 'workspace-write';
  const direct = extra.includes('direct_edits') || extra.includes('direct_tools');
  const write = extra.includes('workspace-write') || (writable && direct);
  const shell = writable && (extra.includes('shell') || (write && (hasBaselineShell(target.provider) || next.capabilities.includes('shell'))));
  if (!auto && !write && !shell && !network && !onlineShell && !(delegated && extra.includes('shell'))) return;
  const items: { icon: 'files' | 'terminal' | 'globe' | 'review'; name: string; detail: string }[] = [];
  if (delegated || write) items.push({
    icon: 'files', name: ui('文件与目录', 'Files and folders'),
    detail: delegated && !writable ? ui('以只读沙箱启动，审查器仍可批准额外写入。需要严格只读时请选择手动审查。',
      'Starts in a read-only sandbox. The reviewer may grant writes. Choose manual review for strict read-only access.')
      : delegated ? ui('可修改或删除工作区文件，也可能获准访问其他目录。',
      'Can change or delete workspace files. The reviewer can grant access to other folders.')
      : direct ? ui('允许的工作区编辑会直接执行，无需你逐项确认。', 'Permitted workspace edits can run without asking you again.')
      : ui('可在工作区创建、修改或删除文件。', 'Can create, edit or delete workspace files.'),
  });
  if (delegated || shell) items.push({
    icon: 'terminal', name: ui('终端命令', 'Terminal commands'),
    detail: delegated ? ui('审查通过的命令可能在沙箱外执行，无需你逐项确认。',
      'Approved commands can run outside the sandbox without asking you again.')
      : ui('命令可在沙箱允许的范围内修改工作区。', 'Sandboxed commands can change workspace files.'),
  });
  if (delegated || network || onlineShell) items.push({
    icon: 'globe', name: ui('网络访问', 'Network access'),
    detail: onlineShell ? ui('网页读取也会允许沙箱内的命令联网并发送数据。',
      'Web fetch also allows sandboxed commands to access the internet and send data.')
      : delegated ? ui('审查器可能批准命令联网并发送数据，关闭网页工具也不限制这类请求。',
      'The reviewer can allow commands to send data online even with web tools off.')
      : ui('命令可以向获准的域名发送数据。', 'Commands can send data to the approved domains.'),
  });
  if (auto && !delegated) items.push({
    icon: 'review', name: ui('自动授权', 'Automatic approvals'),
    detail: ui('平台可以批准额外读取和已启用的工具调用，部分操作不会再询问你。',
      'The provider may approve extra reads and enabled tool calls without asking you.'),
  });
  const title = auto ? (target.provider === 'codex' ? ui('启用 Codex 自动审查？', 'Enable Codex auto-review?') : ui('启用原生自动审查？', 'Enable native auto-review?'))
    : write && direct ? ui('允许直接编辑工作区？', 'Allow direct workspace edits?')
    : write ? ui('允许写入工作区？', 'Allow workspace writes?') : ui('扩展命令权限？', 'Expand command access?');
  const note = auto ? ui('自动审查可能误判并消耗额外额度。请确认你信任此任务和工作区。',
    'Automatic review can make mistakes and use extra quota. Only proceed if you trust this task and workspace.')
    : ui('错误指令可能导致文件丢失或数据泄露。请核对申请范围。', 'Check the requested scope. A mistake could cause data loss or exposure.');
  return { title, items, note };
}

export type PermissionWarning = NonNullable<ReturnType<typeof warningFor>>;

export function cardDetails(target: Identity, extra: string[], next: Launch, scope: PermissionRequest['permission_scope']) {
  return { recipient: target.provider + ' / ' + target.model, cwd: target.cwd, paths: next.readPaths,
    warning: warningFor(target, extra, next),
    text: permissionMessage(extra, { ...next, readPaths: undefined }, scope) };
}

export async function approvePermissions(target: Identity, extra: string[], next: Launch, scope: PermissionRequest['permission_scope'], signal?: AbortSignal) {
  const warning = warningFor(target, extra, next);
  const detail = permissionMessage(extra, next, scope);
  const message = warning ? [warning.title, detail, ...warning.items.map(row => row.detail), warning.note].join('\n') : detail;
  if (!await approveAction(target, message, signal))
    throw Error(ui('未确认扩大权限，未启动任务。','Permission change declined or confirmation unavailable. No task started.'));
}
