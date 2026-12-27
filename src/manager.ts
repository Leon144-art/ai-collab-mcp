import { ui } from './locale.js';
import type { CardApprovals } from './card-approvals.js';
import { readTargets, verifyTargets } from './local-dialog.js';
import { approveAttach, attachmentMessage } from './attach.js';
import { diagnostic } from './diagnostics.js';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, realpath, stat, writeFile, type FileHandle } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { assertTurn, messageRoute, modelReport, publicTurn, type TurnTarget } from './routing.js';
import { Store, workerExited } from './store.js';
import { active, canPrompt, inlineIdleMs, type Settings, type Task, type TaskView } from './types.js';
import { assertNativeView, assertReadBoundary, assertSessionPolicy, providerIds, type Provider } from './platforms.js';
import { ModelConfiguration } from './model-config.js';
import { effortPattern } from './effort.js';
import { limitsFor, ModelPolicy } from './model-policy.js';
import { reviewsOutsideSandbox } from './task-capabilities.js';
import { validateSessionControl } from './session-controls.js';
import { ResultNavigator, validateResultSelection } from './result-view.js';
import { approvePermissions, expansion, launchPermissions, cardDetails, permissionFields, sessionAccess,
  type Launch, type PermissionRequest } from './permissions.js';
import { cliEnvironment } from './cli-environment.js';
import { workerBinaries } from './settings.js';
import { TaskChanges } from './task-wait.js';
import { checkDraft, consumeDraft, readDraft, writeDraft } from './permission-draft.js';
import { cardDefaults, defaultTools, readDefaults, saveDefaults, type Defaults } from './permission-defaults.js';
import { viewDefaults } from './view-defaults.js';

const webOverride = z.boolean().optional()
  .describe('This turn only. Toggle supported web tools, not all network access. Next turn restores session settings. agy controls URL reads only.');

// Validate on the server without repeating the full UUID regex in every tool declaration.
export const conversationId = z.string().pipe(z.uuid()).optional().describe('Expected root task ID.');
export const startSchema = z.object({
  ...permissionFields,
  resume_session_id: z.union([z.uuid(), z.string().regex(/^session-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)]).pipe(z.string().toLowerCase()).optional().describe('Only for an idle, explicitly selected external Codex or Antigravity UUID, or DSH session-UUID. Local Mac confirmation required. Use continue_task for existing MCP tasks.'),
  request_id: z.string().pipe(z.uuidv4().toLowerCase()).optional().describe('UUIDv4 for deduplication. Becomes task_id.'),
  provider: z.enum(providerIds).describe('Recipient CLI.'),
  initiator_model: z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).optional()
    .describe('Fill automatically with your current model name when known, unless the user supplied a label. Never guess or use a client name.'),
  session_name: z.string().trim().min(1).max(80)
    .refine(value => !value.startsWith('-') && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value), 'Use a single-line topic.')
    .optional().describe('Usually omit for automatic naming. Keep a user-supplied title. If a custom title helps, describe the task briefly and naturally. The recipient may see it.'),
  prompt: z.string().trim().min(1).max(100_000).describe('Ask the question directly. Include relevant scope and explicit requirements.'),
  cwd: z.string().min(1).describe('Absolute work directory. Isolate materials for independent review.'),
  context: z.string().max(200_000).optional().describe('Selected reference material.'),
  access: z.enum(['read-only', 'workspace-write']).default('read-only')
    .describe('Initial workspace sandbox. Native Auto may approve additional writes. Claude read-only shell retains temp/runtime writes.'),
  web: webOverride,
  capabilities: permissionFields.capabilities.describe('Omit for model tool defaults. Exact list replaces defaults. [] clears extras. agy shell + web_fetch enables command networking.'),
  shell_network_domains: permissionFields.shell_network_domains.describe('Claude shell hosts, optional *. and :port. Empty denies shell network.'),
  context_mode: z.enum(['clean', 'native']).default('clean')
    .describe('clean limits native settings by CLI. agy may still load rules/hooks. native may run external tools outside sandbox. Neither isolates file reads. New resumable native Codex sessions use App Server (sidebar + live input).'),
  model: z.string({ error: 'An explicit resolved model ID is required. Reuse a clear user choice in this chat or ask before starting.' })
    .trim().min(1).max(100).describe('Explicitly selected model ID.'),
  effort: z.string().regex(effortPattern).optional()
    .describe('Native level. If unsure, use guidance topic=efforts with recipient and model.'),
  verbosity: z.enum(['low', 'medium', 'high']).optional().describe('Codex model verbosity only.'),
  reasoning_summary: z.enum(['auto', 'concise', 'detailed', 'none']).optional().describe('Codex only.'),
  auto_compact_tokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
    .describe('History compaction threshold. Claude range 100000..1000000.'),
  inherit_model_config: z.boolean().default(true)
    .describe('False skips saved preferences. Native capabilities still apply.'),
  session_policy: z.enum(['resumable', 'single-use']).default('resumable')
    .describe('single-use disables native history and resume. Local records remain.'),
  require_verified_read_boundary: z.boolean().default(false)
    .describe('Reject unless the CLI has a verified read boundary. Check topic=permissions. No file allowlist.'),
  timeout_seconds: z.number().int().min(5).max(3600).default(600),
}).strict();
export const continueSchema = z.object({
  ...permissionFields,
  conversation_id: conversationId,
  task_id: z.string(),
  prompt: z.string().trim().min(1).max(100_000),
  context: startSchema.shape.context.describe('New reference material only.'),
  effort: startSchema.shape.effort.describe('Optional native level for this and later turns. Omit to keep the previous level. Never changes the model ID.'),
  timeout_seconds: z.number().int().min(5).max(3600).optional(),
  web: webOverride,
  capabilities: permissionFields.capabilities.describe('Omit to keep session tools. An explicit list replaces them within permission_scope.'),
}).strict();
export const controlSchema = z.object({
  conversation_id: conversationId,
  task_id: z.string(),
  operation: z.enum(['compact']).describe('Query guidance by recipient and operation for platform limits.'),
  options: z.record(z.string(), z.unknown()).default({}),
  timeout_seconds: z.number().int().min(5).max(3600).optional(),
}).strict();

function viewOptions(provider: Provider, view?: TaskView, parent?: Task) {
  if (view === 'native' || (view === undefined && parent?.nativeView)) {
    assertNativeView(provider);
    return { nativeView: true as const };
  }
  if (view === 'inline' || (view === undefined && parent?.inlineView)) return { inlineView: true as const, captureDetails: true };
  return { captureDetails: view ?? parent?.captureDetails };
}

export function continuationBlock(task: Task): string | null {
  if (task.sessionPolicy === 'single-use') return 'single_use_session';
  if (active(task.status)) return 'task_still_running';
  if (task.round === 1 && task.resumeSessionId && !task.sessionId && !task.continuationError) return 'resume_unconfirmed';
  if (task.continuationError) return task.continuationError;
  if (task.resumeSessionId && task.sessionId && task.sessionId !== task.resumeSessionId) return 'session_mismatch';
  if (task.continuedBy) return 'newer_turn_exists';
  if (!task.sessionId && !task.resumeSessionId) return 'missing_session_id';
  return null;
}

export function summary(original: Task, parent?: Task) {
  const task = publicTurn(original);
  const blocked = continuationBlock(task) ?? (task.privateTurn && !task.sharedAgain ? 'private_context' : null);
  return {
    task_id: task.id, route: messageRoute(task), provider: task.provider, status: task.status, cwd: task.cwd,
    view: task.inlineView ? 'inline' as const : task.nativeView ? 'native' as const : task.captureDetails && !task.operation ? true : undefined,
    access: task.access, context_mode: task.contextMode, round: task.round,
    parent_id: task.parentId, continued_by: task.continuedBy,
    // A gap is only a hint. The host owns visibility and a user can refresh any card.
    ...(task.inlineView && parent?.finishedAt && Date.parse(task.createdAt) - Date.parse(parent.finishedAt) >= inlineIdleMs
      ? { inlineMayBePaused: true } : {}),
    ...(task.agyAcp ? { transport: 'acp' } : {}),
    ...(task.appServer ? { transport: 'app-server', sidebar: task.sidebar,
      ...(task.interjections?.length ? { interjections: task.interjections.length } : {}) } : {}),
    ...(task.sessionName ? { session_name: task.sessionName } : {}),
    session_id: task.sessionId, created_at: task.createdAt, started_at: task.startedAt,
    finished_at: task.finishedAt, progress: task.progress, error: task.error,
    session_policy: task.sessionPolicy ?? 'resumable', history_mode: !task.resumeSessionId ? 'new'
      : blocked === 'session_mismatch' ? 'session_mismatch' : task.sessionId ? 'resumed' : 'resume_unconfirmed',
    ...(task.operation ? { operation: task.operation, control_options: task.controlOptions ?? {}, compaction: task.compaction ?? null } : {}),
    require_verified_read_boundary: task.requireVerifiedReadBoundary ?? false,
    ...(task.readPaths ? { read_paths: task.readPaths.map(t => t.path) } : {}),
    ...(task.approvalMode ? { approval_mode: task.approvalMode } : {}),
    capabilities: task.capabilities ?? [], shell_network_domains: task.shellNetworkDomains ?? [],
    model_parameters: {
      model: task.model ?? null, effort: task.effort ?? null, verbosity: task.verbosity ?? null,
      reasoning_summary: task.reasoningSummary ?? null, auto_compact_tokens: task.autoCompactTokens ?? null,
      requested_model: task.requestedModel ?? null, reported_model: task.reportedModel ?? null,
      model_report: modelReport(task), snapshot_captured: task.modelConfigResolved ?? false, sources: task.modelConfigSources ?? {},
    },
    can_continue: blocked === null, cannot_continue_reason: blocked,
    timing: {
      worker_start_delay_ms: task.startedAt ? Math.max(0, Date.parse(task.startedAt) - Date.parse(task.createdAt)) : null,
      execution_ms: task.executionMs ?? null, first_event_ms: task.firstEventMs ?? null,
    },
  };
}

export class Manager {
  approvals?: CardApprovals;
  readonly store: Store;
  readonly modelPolicy: ModelPolicy;
  readonly resultNavigator: ResultNavigator;
  constructor(readonly settings: Settings, readonly modelConfiguration = new ModelConfiguration(undefined, { ...process.env, ...workerBinaries(settings) })) {
    this.store = new Store(settings.stateDir, settings.conversationsDir);
    this.modelPolicy = new ModelPolicy(settings.modelPolicyPath);
    this.resultNavigator = new ResultNavigator(settings.inlineResultChars);
  }

  checkChild() {
    if (process.env.AI_COLLAB_CHILD === '1') throw new Error('Recursive collaboration and access to initiator tools are disabled inside worker sessions.');
  }

  async targets(recipient?: Provider, discover = false) {
    this.checkChild();
    const policy = await this.modelPolicy.describe();
    if (!policy.valid || !policy.enabled) return { enabled: false, error: policy.error ?? 'Collaboration is disabled.' };
    const providers = recipient ? [recipient] : providerIds;
    return { enabled: true, targets: await Promise.all(providers.map(async provider => {
      const allowed = Object.entries(policy.models[provider] ?? {}).filter(([, enabled]) => enabled).map(([id]) => id);
      const restricted = policy.limits
        ? { limits: Object.fromEntries(allowed.map(id => [id, limitsFor(policy, provider, id)])) } : {};
      if (!discover) return { provider, allowed, ...restricted };
      const local = await this.modelConfiguration.describe(provider);
      const saved = local.defaults.model;
      const model = saved && Object.hasOwn(local.aliases, saved) ? local.aliases[saved] : saved;
      const known = new Set(local.known_models.map(entry => entry.id));
      if (model) known.add(model);
      return { provider, allowed, ...restricted, saved_default: model ?? null, default_allowed: !!model && allowed.includes(model),
        local_not_allowed: [...known].filter(id => !allowed.includes(id)) };
    })) };
  }

  private async currentSummaries(tasks: Task[]) {
    const results = tasks.map(task => summary(task));
    if (!results.some(result => result.can_continue)) return results;
    // One fresh policy read for an entire listing; task history eligibility is separate.
    let policy: Awaited<ReturnType<ModelPolicy['read']>> | undefined;
    let readError: string | undefined;
    try { policy = await this.modelPolicy.read(); }
    catch (error) { readError = (error as Error).message; }
    return results.map((result, index) => {
      if (!result.can_continue) return result;
      let denial = readError;
      if (policy) {
        const task = tasks[index]!;
        try { this.modelPolicy.check(policy, task.provider, task.model, { access: sessionAccess(task), contextMode: task.contextMode }); }
        catch (error) { denial = (error as Error).message; }
      }
      return denial ? { ...result, can_continue: false, cannot_continue_reason: 'model_access_denied', model_access_error: denial } : result;
    });
  }

  private async capacity(requestId?: string) {
    const { tasks } = await this.store.inventory(0, requestId);
    if (tasks.filter(task => active(task.status)).length >= this.settings.maxConcurrent) {
      throw new Error(`Concurrency limit reached (${this.settings.maxConcurrent}). Wait or cancel an active task.`);
    }
    return tasks;
  }

  private async launch(task: Task, running: Task[], parent?: Task): Promise<Task> {
    await this.store.write(task, 'create');
    await this.store.recordActive(task.id, running);
    let log: FileHandle | undefined;
    try {
      if (parent) {
        // A detached worker may survive the manager. Save the continuation before spawning it.
        parent.continuedBy = task.id;
        await this.store.write(parent, 'links');
      }
      log = await open(join(this.store.path(task.id), 'worker.log'), 'a', 0o600);
      const review = this.approvals && canPrompt(task.approvalMode, task.provider) && !task.operation;
      const pipe = review && this.approvals?.enabled && !task.privateTurn;
      const child = spawn(process.execPath, [fileURLToPath(new URL('./worker.js', import.meta.url)), task.id], {
        detached: true,
        stdio: pipe ? ['ignore', log.fd, log.fd, 'ipc'] : ['ignore', log.fd, log.fd],
        env: {
          ...cliEnvironment(task.provider, process.env, true),
          ...(review ? { AI_COLLAB_CARD_REVIEW: '1' } : {}),
          AI_COLLAB_STATE_DIR: this.settings.stateDir,
          AI_COLLAB_CONVERSATIONS_DIR: this.store.records.dir,
          ...workerBinaries(this.settings, task.provider),
          AI_COLLAB_MODEL_POLICY_FILE: this.modelPolicy.path,
        },
      });
      if (pipe) this.approvals!.connect(child, task);
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      task.workerPid = child.pid;
      child.unref();
      await this.store.write(task);
      if (parent && task.round % 8 === 0) await this.store.checkpoint(task);
      return task;
    } catch (error) {
      task.status = 'failed';
      task.continuationError = 'launch_failed';
      task.error = `Could not start worker: ${diagnostic(error)}`;
      task.finishedAt = new Date().toISOString();
      await this.store.write(task);
      if (parent) {
        // The worker cannot invoke the CLI until it acquires the lock and sees an active task.
        parent.continuedBy = undefined;
        await this.store.write(parent, 'links');
      }
      throw error;
    } finally { await log?.close(); }
  }

  protected approvePermissions = approvePermissions;
  protected approveAttach = approveAttach;

  async start(input: unknown, view?: TaskView, signal?: AbortSignal) {
    return this.startNew(input, view, undefined, signal);
  }

  // Only the authenticated operator may create a user-authored, independent
  // root. Bind the workspace and permission ceiling to the selected turn.
  async startFromUser(target: TurnTarget, choice: {
    prompt: string; model: string; effort?: string; access: Task['access'];
    sessionPolicy: NonNullable<Task['sessionPolicy']>; capabilities: NonNullable<Task['capabilities']>;
  }) {
    this.checkChild();
    const parent = await this.store.read(target.taskId, target.conversationId);
    assertTurn(parent, target);
    return this.startNew({
      provider: parent.provider, cwd: parent.cwd, prompt: choice.prompt, model: choice.model, effort: choice.effort,
      session_policy: choice.sessionPolicy, access: choice.access, capabilities: choice.capabilities,
      shell_network_domains: choice.capabilities.includes('shell') ? parent.shellNetworkDomains : undefined,
      context_mode: 'clean', inherit_model_config: false, require_verified_read_boundary: parent.requireVerifiedReadBoundary,
      timeout_seconds: parent.timeoutSeconds,
    }, true, target);
  }

  private async startNew(input: unknown, view?: TaskView, from?: TurnTarget, signal?: AbortSignal) {
    this.checkChild();
    const data = startSchema.parse(input);
    if (data.provider === 'dsh' && (data.access !== 'read-only' || data.context_mode !== 'clean' || data.web)) throw new Error('DSH only supports clean read-only without web overrides');
    const attach = data.resume_session_id;
    if (attach && (from || data.read_paths || data.permission_scope || !['codex', 'antigravity', 'dsh'].includes(data.provider) ||
        (data.provider === 'dsh') !== attach.startsWith('session-') ||
        data.context_mode !== 'clean' || data.access !== 'read-only' || data.session_policy !== 'resumable' ||
        data.context !== undefined || data.session_name || data.prompt.length > 600 ||
        /[\p{Bidi_Control}\u0000]/u.test(data.prompt))) {
      throw new Error('Attach requires a matching Codex, Antigravity or DSH identifier, clean, read-only, resumable and a short plain prompt without context or title.');
    }
    const mode = view ?? (await viewDefaults(this.settings.viewDefaultsPath))[data.provider];
    const display = viewOptions(data.provider, mode);
    assertReadBoundary(data.provider, data.require_verified_read_boundary);
    assertSessionPolicy(data.provider, data.session_policy);
    const appServer = data.provider === 'codex' && data.context_mode === 'native' && data.session_policy === 'resumable';
    let taskCapabilities: Launch | undefined;
    let modelTools: Task['capabilities'];
    if (!isAbsolute(data.cwd)) throw new Error('cwd must be an absolute path.');
    const cwd = await realpath(data.cwd);
    if (!(await stat(cwd)).isDirectory()) throw new Error('cwd must be an existing directory.');
    const modelParameters = await this.modelConfiguration.resolve(data.provider, {
      model: data.model, effort: data.effort, verbosity: data.verbosity,
      reasoningSummary: data.reasoning_summary, autoCompactTokens: data.auto_compact_tokens,
      inheritModelConfig: data.inherit_model_config,
    }, async model => {
      const policy = await this.modelPolicy.assertAllowed(data.provider, model, {
        access: data.access, contextMode: data.context_mode, capabilities: data.capabilities,
      });
      // Keep fixed transports and clients without a review channel on their existing path.
      const defaultMode = data.provider === 'dsh' || attach || mode === 'native' ? 'deny'
        : policy.approval_defaults?.[data.provider] ?? (this.approvals?.enabled === false ? 'deny' : undefined);
      const limits = limitsFor(policy, data.provider, model);
      const saved = !attach && !from ? await readDefaults(this.store, data.provider, model) : undefined;
      if (saved) modelTools = defaultTools(data.provider, saved.request, limits);
      taskCapabilities = launchPermissions(data.provider, data, undefined, limits, appServer, defaultMode, modelTools);
    });
    const permissions = taskCapabilities;
    if (!permissions) throw new Error('Model permissions were not resolved.');
    if (permissions.agyAcp && (attach || mode === 'native')) throw Error('agy ACP requires a new session without the native terminal view.');
    if (from && permissions.approvalMode === 'auto') throw Error('Request automatic approval through start_task.');
    if (data.read_paths) permissions.readPaths = await readTargets(data.read_paths);
    const identity = { provider: data.provider, model: modelParameters.model ?? data.model, contextMode: data.context_mode, cwd };
    const extra = !from && !attach && expansion(identity, permissions, undefined, modelTools);
    let message: { text: string } | undefined;
    if (extra) {
      if (this.approvals) message = cardDetails(identity, extra, permissions, data.permission_scope);
      else await this.approvePermissions(identity, extra, permissions, data.permission_scope, signal);
    }
    if (attach) {
      if (mode === 'native' || /[\p{Cc}\p{Bidi_Control}]/u.test(cwd + modelParameters.model))
        throw new Error('Invalid attachment display or target.');
      signal?.throwIfAborted();
      const target = {
        id: attach, provider: data.provider, model: modelParameters.model ?? data.model, cwd, prompt: data.prompt,
        initiatorModel: data.initiator_model, capabilities: permissions.capabilities,
      };
      if (this.approvals) message = { text: attachmentMessage(target) };
      else await this.approveAttach(target, signal);
    }
    const id = data.request_id ?? randomUUID();
    const launch = () => this.store.locked(async () => {
      let excludedSessionId: string | undefined;
      if (from) {
        const current = await this.store.read(from.taskId, from.conversationId);
        assertTurn(current, from);
        await this.store.checkControl(current.rootId, true);
        if (current.continuedBy || current.cwd !== cwd || current.provider !== data.provider) throw new Error(ui('目标或工作目录已变化，请重新选择。', 'The target or working directory changed. Select it again.'));
        if ((data.access === 'workspace-write' && current.access !== 'workspace-write') ||
            permissions.capabilities.some(c => !current.capabilities?.includes(c)) ||
            data.shell_network_domains?.some(d => !current.shellNetworkDomains?.includes(d)) ||
            (current.requireVerifiedReadBoundary && !data.require_verified_read_boundary) ||
            (current.sessionPolicy === 'single-use' && data.session_policy !== 'single-use')) {
          throw new Error(ui('新会话超出了原会话的权限或历史范围。', 'The new session exceeds the original permissions or history scope.'));
        }
        excludedSessionId = current.sessionId ?? current.resumeSessionId;
        await this.modelPolicy.assertAllowed(data.provider, modelParameters.model, {
          access: data.access, contextMode: data.context_mode, capabilities: permissions.capabilities, approvalMode: permissions.approvalMode,
        });
      }
      const tasks = await this.capacity(data.request_id);
      if (attach || extra) {
        await this.modelPolicy.assertAllowed(data.provider, modelParameters.model, {
          access: data.access, contextMode: data.context_mode, capabilities: permissions.capabilities, approvalMode: permissions.approvalMode,
        });
        if (attach && await this.store.managesSession(data.provider, attach)) {
          throw new Error('Session already managed. Use continue_task on its latest task.');
        }
      }
      signal?.throwIfAborted();
      // Concurrent writers must never share a directory or an ancestor directory.
      this.checkWriter(tasks, cwd, data.provider, permissions);
      if (message && await realpath(cwd) !== cwd) throw Error('Workspace changed.');
      if (permissions.readPaths) await verifyTargets(permissions.readPaths);
      return summary(await this.launch({
        id, rootId: id, resumeSessionId: attach, source: from ? 'user' : 'initiator', excludedSessionId, provider: data.provider, cwd, prompt: data.prompt, context: data.context,
        contextMode: data.context_mode, model: data.model,
        ...modelParameters,
        ...permissions,
        sessionPolicy: data.session_policy, sessionName: data.session_name, initiatorModel: data.initiator_model,
        ...(appServer ? { appServer: true } : {}),
        ...display,
        requireVerifiedReadBoundary: data.require_verified_read_boundary,
        timeoutSeconds: data.timeout_seconds, round: 1,
        status: 'starting', createdAt: new Date().toISOString(),
      }, tasks));
    });
    if (data.request_id && this.approvals) {
      if (this.approvals.has(id)) throw Error('Request ID already used.');
      if (message) await this.store.inventory(0, id);
    }
    signal?.throwIfAborted();
    return message ? this.approvals!.offer({ id, root: id, anchor: id }, message, launch) : launch();
  }

  private checkWriter(tasks: Task[], cwd: string, provider: Provider, grant: Launch) {
    const mayWrite = (id: Provider, scope: Pick<Task, 'access' | 'approvalMode' | 'capabilities'>) =>
      scope.access === 'workspace-write' || reviewsOutsideSandbox(id, scope.approvalMode, scope.capabilities);
    const overlaps = (a: string, b: string) => a === b || a.startsWith(b.endsWith('/') ? b : b + '/') || b.startsWith(a.endsWith('/') ? a : a + '/');
    if (mayWrite(provider, grant) && tasks.some(task => active(task.status) && mayWrite(task.provider, task) && overlaps(task.cwd, cwd))) {
      throw new Error('Another writer is active in an overlapping directory. Use a separate worktree or wait.');
    }
  }

  async continue(input: unknown, view?: TaskView, signal?: AbortSignal) {
    this.checkChild();
    const data = continueSchema.parse(input);
    return this.followup(data, { view, signal });
  }

  // Resolve an exact live turn only. A failed steer must never fall through to a paid continuation.
  async steer(target: TurnTarget, text: string, source: 'card' | 'user', signal?: AbortSignal) {
    this.checkChild();
    const prompt = z.string().trim().min(1).max(4000).parse(text);
    const task = await this.store.read(target.taskId, target.conversationId, false);
    assertTurn(task, target);
    if (!task.appServer || task.provider !== 'codex' || task.status !== 'running' || task.privateTurn ||
        task.operation || task.continuedBy || !task.steerKey || task.sessionPolicy !== 'resumable') {
      throw new Error(ui('本轮不再接受插话，请刷新确认。未启动新轮。', 'This turn no longer accepts input. Refresh to check. No new turn started.'));
    }
    await this.store.checkControl(task.rootId, source === 'user');
    await this.modelPolicy.assertAllowed(task.provider, task.model, task);
    await (await import('./steer.js')).sendSteer(task, { source, prompt }, signal);
    return ui('对方已受理本轮插话，不另开一轮。', 'The recipient accepted the message in this turn. No new turn started.');
  }

  async previewCardTurn(parent: Task) {
    const policy = await this.modelPolicy.assertAllowed(parent.provider, parent.model, {
      access: sessionAccess(parent), contextMode: parent.contextMode,
    });
    const limits = limitsFor(policy, parent.provider, parent.model);
    const launch = launchPermissions(parent.provider, {}, parent, limits, parent.appServer);
    const defaults = parent.model && parent.provider !== 'dsh'
      ? await cardDefaults(this.store, parent.provider, parent.model, limits).catch(() => null) : undefined;
    return { ...launch, defaults };
  }

  private async editableTurn(target: Pick<TurnTarget, 'taskId' | 'conversationId'>) {
    const t = await this.store.read(target.taskId, target.conversationId, false);
    if (t.privateTurn || t.continuedBy || t.sessionPolicy === 'single-use' || t.provider === 'dsh' ||
        (!active(t.status) && (!['completed','failed'].includes(t.status) || continuationBlock(t))))
      throw Error(ui('请刷新到最新公开轮次。', 'Refresh to the latest public turn.'));
    await this.store.checkControl(t.rootId);
    return t;
  }

  async saveCardDefaults(target: Pick<TurnTarget, 'taskId' | 'conversationId'>, expected: string | undefined, changes: Defaults) {
    this.checkChild();
    return this.store.locked(async () => {
      const t = await this.editableTurn(target);
      if (!t.model) throw Error('No resolved model.');
      const policy = await this.modelPolicy.assertAllowed(t.provider, t.model, t);
      return saveDefaults(this.store, t.provider, t.model, limitsFor(policy,t.provider,t.model), expected, changes);
    });
  }

  async saveCardPermissions(target: Pick<TurnTarget, 'taskId' | 'conversationId'>, expected?: string, request?: PermissionRequest) {
    this.checkChild();
    return this.store.locked(async () => {
      const t = await this.editableTurn(target);
      if (request) {
        if (!Object.keys(request).some(key => key !== 'permission_scope'))
          throw Error(ui('请选择要调整的权限。', 'Choose a permission to change.'));
        if (request.read_paths?.some(path => !isAbsolute(path))) throw Error(ui('请填写绝对路径。', 'Use absolute paths.'));
        request = { permission_scope: 'turn', ...request };
        const policy = await this.modelPolicy.assertAllowed(t.provider, t.model, {
          access: request.access ?? sessionAccess(t), contextMode: t.contextMode, capabilities: request.capabilities,
        });
        launchPermissions(t.provider, request, t, limitsFor(policy, t.provider, t.model), t.appServer);
      }
      return writeDraft(this.store, t.id, expected, request);
    });
  }

  // Stage context without running a model. Never mutate a live worker's snapshot.
  async noteFromCard(target: TurnTarget, text: string) {
    this.checkChild();
    const prompt = z.string().trim().min(1).max(4000).parse(text);
    await this.store.locked(async () => {
      const parent = await this.store.read(target.taskId, target.conversationId, false);
      assertTurn(parent, target);
      await this.store.checkControl(parent.rootId);
      if (parent.privateTurn || parent.status !== 'completed' || continuationBlock(parent)) {
        throw new Error(ui('请核对最新可续接的公开轮次。', 'Check the latest resumable public turn.'));
      }
      if (parent.notice) throw new Error(ui('已有待同步消息，请先处理。', 'Resolve the pending note first.'));
      parent.notice = prompt;
      parent.noticeFromCard = true;
      parent.noticeId = randomUUID();
      await this.store.write(parent, 'links');
    });
  }

  async withdrawCardNote(target: Pick<TurnTarget, 'taskId' | 'conversationId'>, noticeId: string) {
    this.checkChild();
    await this.store.locked(async () => {
      const parent = await this.store.read(target.taskId, target.conversationId, false);
      await this.store.checkControl(parent.rootId);
      if (parent.privateTurn || parent.status !== 'completed' || parent.continuedBy ||
          !parent.notice || !parent.noticeFromCard || (parent.noticeId ?? parent.id) !== noticeId) {
        throw new Error(ui('待同步消息已变化或已随请求发出，请刷新核对。', 'The pending note changed or was sent. Refresh to check.'));
      }
      delete parent.notice;
      delete parent.noticeFromCard;
      delete parent.noticeId;
      await this.store.write(parent, 'links');
    });
  }

  // Card input is not an authenticated operator. Use ordinary continuation checks.
  async continueFromCard(target: TurnTarget, prompt: string, preview: Launch & { draftId?: string }, options?: PermissionRequest, signal?: AbortSignal) {
    this.checkChild();
    const data = continueSchema.parse({ ...options, task_id: target.taskId, conversation_id: target.conversationId, prompt });
    return this.followup(data, { card: { ...target, preview }, view: 'inline', signal });
  }

  // Internal only. A future authenticated UI must bind the target separately
  // from message text. Never register this method as an MCP tool.
  async continueFromUser(target: TurnTarget, prompt: string, direct = false) {
    this.checkChild();
    const selected = { ...target };
    const data = continueSchema.parse({ task_id: selected.taskId, conversation_id: selected.conversationId, prompt });
    return this.followup(data, { userTarget: selected, direct });
  }

  async compactFromUser(target: TurnTarget, focus?: string) {
    this.checkChild();
    const control = controlSchema.parse({ task_id: target.taskId, conversation_id: target.conversationId,
      operation: 'compact', options: focus ? { focus } : {} });
    return this.followup({ task_id: target.taskId, conversation_id: target.conversationId, prompt: 'compact' },
      { control, userTarget: target });
  }

  async control(input: unknown) {
    this.checkChild();
    const data = controlSchema.parse(input);
    return this.followup({ task_id: data.task_id, conversation_id: data.conversation_id,
      prompt: data.operation, timeout_seconds: data.timeout_seconds }, { control: data });
  }

  private async followup(data: z.infer<typeof continueSchema>, { control, view, userTarget, direct, card, signal }: {
    signal?: AbortSignal; card?: TurnTarget & { preview: Launch & { draftId?: string } };
    control?: z.infer<typeof controlSchema>; view?: TaskView; userTarget?: TurnTarget; direct?: boolean;
  }) {
    // Never apply a public card request to private turns or a session operation.
    // Resolve it before the normal policy / approval flow, then guard against
    // changes (including undo) while a human is reviewing a pending launch.
    const draft = await readDraft(this.store, data.task_id);
    if (card) checkDraft(draft, card.preview.draftId);
    const saved = draft?.request;
    const turnOnly = data.permission_scope === 'turn';
    if (saved) {
      if (direct || control) throw Error(ui('请先处理卡片已保存的下轮权限。', 'Resolve the saved next-turn permissions first.'));
      const { permission_scope, ...changes } = saved;
      // A path-only edit has no bearing on other settings' lifetimes.
      if (Object.keys(changes).some(key => key !== 'read_paths')) data.permission_scope = permission_scope;
      data = { ...data, ...changes };
      if (saved.capabilities) {
        delete data.web;
        if (!saved.capabilities.includes('shell')) delete data.shell_network_domains;
      }
    }
    const resolvePermissions = (parent: Task, limits: ReturnType<typeof limitsFor>) => {
      const launch = launchPermissions(parent.provider, data, parent, limits, parent.appServer);
      // Choosing "Rest of session" must not promote a caller's one-turn extras.
      if (turnOnly && data.permission_scope === 'session' && saved) {
        const base = launchPermissions(parent.provider, saved, parent, limits, parent.appServer);
        launch.resumePermissions = { access: base.access, approvalMode: base.approvalMode ?? 'deny',
          capabilities: base.capabilities, shellNetworkDomains: base.shellNetworkDomains };
      }
      return launch;
    };
    // Probe only an explicit override, outside the task lock and without loading saved defaults.
    const changing = data.access !== undefined || data.capabilities !== undefined || data.shell_network_domains !== undefined
      || data.web === true || data.read_paths !== undefined || data.approval_mode !== undefined;
    const checked = !changing && data.effort === undefined ? undefined : await this.store.read(data.task_id, data.conversation_id, false);
    if (checked) {
      const blocked = continuationBlock(checked);
      if (blocked) throw new Error(`Cannot resume this turn: ${blocked}.`);
      if (data.effort !== undefined) await this.modelConfiguration.resolve(checked.provider, {
        model: checked.model, effort: data.effort, inheritModelConfig: false,
      }, model => this.modelPolicy.assertAllowed(checked.provider, model, {
        access: data.access ?? sessionAccess(checked), contextMode: checked.contextMode, capabilities: data.capabilities,
      }));
    }
    // Never wait for a person while holding the store lock. Pin the resolved scope
    // and session, then re-check the live policy and continuation under the lock.
    let requested: Launch | undefined;
    let message: { text: string } | undefined;
    if (checked && changing) {
      if (card) assertTurn(checked, card);
      if (checked.continuedBy || active(checked.status) || checked.sessionPolicy === 'single-use' || !(checked.sessionId ?? checked.resumeSessionId)
        || (card && (checked.privateTurn || !['completed','failed'].includes(checked.status))) || (checked.privateTurn && !checked.sharedAgain))
        throw Error('Select the latest stopped, resumable turn.');
      await this.store.checkControl(checked.rootId);
      const policy = await this.modelPolicy.assertAllowed(checked.provider, checked.model, {
        access: data.access ?? sessionAccess(checked), contextMode: checked.contextMode, capabilities: data.capabilities,
      });
      requested = resolvePermissions(checked, limitsFor(policy, checked.provider, checked.model));
      if (data.read_paths) requested.readPaths = await readTargets(data.read_paths);
      const extra = expansion(checked, requested, checked);
      if (extra) {
        if (this.approvals) message = cardDetails(checked, extra, requested, data.permission_scope);
        else await this.approvePermissions(checked, extra, requested, data.permission_scope, signal);
      }
    }
    signal?.throwIfAborted();
    const id = randomUUID();
    const launch = () => this.store.locked(async () => {
      const tasks = await this.capacity();
      // Links and authorization need only metadata. Recheck the target and policy after the probe.
      const parent = await this.store.read(data.task_id, data.conversation_id, false);
      checkDraft(await readDraft(this.store, parent.id), draft?.id);
      if (checked && (checked.rootId !== parent.rootId || checked.provider !== parent.provider || checked.model !== parent.model
        || checked.cwd !== parent.cwd || checked.contextMode !== parent.contextMode || checked.appServer !== parent.appServer
        || (checked.sessionId ?? checked.resumeSessionId) !== (parent.sessionId ?? parent.resumeSessionId))) {
        throw new Error('Continuation target changed during validation.');
      }
      if (userTarget) assertTurn(parent, userTarget);
      if (card) {
        assertTurn(parent, card);
        if (parent.privateTurn || !['completed','failed'].includes(parent.status)) throw new Error(ui('只可接续已结束的公开轮次。', 'Only stopped public turns can continue.'));
      }
      await this.store.checkControl(parent.rootId, !!userTarget);
      if (parent.privateTurn && !parent.sharedAgain && !direct) throw new Error(ui('私聊上下文尚未交还。', 'Control of the private session has not been released.'));
      if (parent.notice && (direct || control)) throw new Error(ui('请先处理待同步的公开消息。', 'Resolve the pending public note first.'));
      assertReadBoundary(parent.provider, parent.requireVerifiedReadBoundary);
      assertSessionPolicy(parent.provider, parent.sessionPolicy);
      const policy = await this.modelPolicy.assertAllowed(parent.provider, parent.model, {
        access: data.access ?? sessionAccess(parent), contextMode: parent.contextMode, capabilities: data.capabilities,
      });
      if (parent.sessionPolicy === 'single-use') throw new Error('A single-use session cannot be continued. Start a new task with selected context.');
      if (active(parent.status)) throw new Error('Wait for the active task to stop before continuing its session.');
      const sessionId = parent.sessionId ?? parent.resumeSessionId;
      if (!sessionId) throw new Error('The provider did not return a resumable session ID.');
      if (parent.continuedBy) throw new Error(`This turn already has a continuation: ${parent.continuedBy}`);
      const blocked = continuationBlock(parent);
      if (blocked) throw new Error(`Cannot resume this turn: ${blocked}.`);
      if (tasks.some(task => active(task.status) && task.rootId === parent.rootId)) throw new Error('Another turn is active in this conversation.');
      if (parent.parentId && !parent.workerPid && !parent.sessionId && (await this.store.read(parent.parentId)).continuedBy !== parent.id) {
        throw new Error('Cannot resume an unreserved continuation. Retry from its parent.');
      }
      if (control) validateSessionControl(parent.provider, control.operation, control.options, parent.contextMode);
      const limits = limitsFor(policy, parent.provider, parent.model);
      const taskCapabilities = resolvePermissions(parent, limits);
      if (parent.agyAcp && view === 'native') throw Error('Native terminal view is unavailable for ACP sessions.');
      if (requested?.readPaths) taskCapabilities.readPaths = requested.readPaths;
      if (requested && JSON.stringify(requested) !== JSON.stringify(taskCapabilities))
        throw Error('Permission scope changed. Submit again.');
      // Compare the queued baseline separately from the operator-approved change.
      const shown = card?.preview;
      const baseline = shown && changing ? launchPermissions(parent.provider, {}, parent, limits, parent.appServer) : taskCapabilities;
      if (shown && ((baseline.access === 'workspace-write' && shown.access !== baseline.access) ||
          baseline.approvalMode !== shown.approvalMode || baseline.capabilities.some(id => !shown.capabilities.includes(id)) ||
          baseline.shellNetworkDomains.some(domain => !shown.shellNetworkDomains.includes(domain)))) {
        throw new Error(ui('下轮权限已扩大，请刷新并核对后再发送。', 'Permissions increased for the next turn. Refresh and review before sending.'));
      }
      if (await realpath(parent.cwd) !== parent.cwd || !(await stat(parent.cwd)).isDirectory()) {
        throw new Error('The original workspace path changed. Start a new task with an explicit directory.');
      }
      signal?.throwIfAborted();
      this.checkWriter(tasks, parent.cwd, parent.provider, taskCapabilities);
      if (requested?.readPaths) await verifyTargets(requested.readPaths);
      const task: Task = {
        id, rootId: parent.rootId, parentId: parent.id, provider: parent.provider,
        cwd: parent.cwd, prompt: data.prompt, contextMode: parent.contextMode,
        ...(parent.notice ? { includesNotice: true, includesCardNotice: parent.noticeFromCard,
          context: parent.notice + (data.context ? '\n\nReference material:\n' + data.context : '') } : { context: data.context }),
        ...(direct ? { privateTurn: true } : {}),
        ...(control ? { operation: control.operation, controlOptions: control.options } : { source: card ? 'card' : userTarget ? 'user' : 'initiator' }),
        ...taskCapabilities,
        model: parent.model, timeoutSeconds: data.timeout_seconds ?? parent.timeoutSeconds,
        effort: data.effort ?? parent.effort, verbosity: parent.verbosity, reasoningSummary: parent.reasoningSummary,
        autoCompactTokens: parent.autoCompactTokens, requestedModel: parent.requestedModel,
        modelConfigResolved: parent.modelConfigResolved, modelSnapshot: parent.modelSnapshot,
        modelConfigSources: data.effort === undefined ? parent.modelConfigSources : { ...parent.modelConfigSources, effort: 'task' },
        sessionPolicy: parent.sessionPolicy ?? 'resumable', sessionName: parent.sessionName,
        appServer: parent.appServer, initiatorModel: parent.initiatorModel,
        ...(control ? { captureDetails: parent.captureDetails } : viewOptions(parent.provider, direct ? false : view, parent)),
        requireVerifiedReadBoundary: parent.requireVerifiedReadBoundary,
        round: parent.round + 1, resumeSessionId: sessionId,
        status: 'starting', createdAt: new Date().toISOString(),
      };
      const started = await this.launch(task, tasks, parent);
      if (draft) await consumeDraft(this.store, parent.id);
      return summary(started, parent);
    });
    return message && checked ? this.approvals!.offer({ id, root: checked.rootId, anchor: checked.id }, message, launch) : launch();
  }

  async get(id?: string, offset?: number, limit?: number, waitSeconds = 0, includeResult?: boolean, sections?: string[], indexOffset?: number,
    waiting: { untilDone?: boolean; signal?: AbortSignal; conversationId?: string } = {}) {
    this.checkChild();
    validateResultSelection(id !== undefined, offset, limit, includeResult, sections, indexOffset);
    if (waiting.untilDone && waitSeconds !== 0) throw new Error('Choose wait_until_done or wait_seconds, not both.');
    if (id === undefined && (waitSeconds !== 0 || waiting.untilDone)) throw new Error('Waiting requires task_id.');
    waiting.signal?.throwIfAborted();
    if (id === undefined) {
      if (waiting.conversationId !== undefined) throw new Error('conversation_id requires task_id.');
      const { tasks, ...warnings } = await this.store.locked(() => this.store.inventory(20));
      return { tasks: await this.currentSummaries(tasks), ...warnings };
    }
    const end = performance.now() + waitSeconds * 1000;
    let task = await this.store.read(id, waiting.conversationId);
    if (active(task.status) && (waitSeconds > 0 || waiting.untilDone)) {
      const changes = new TaskChanges(this.store.path(id));
      const revision = async () => {
        const info = await stat(join(this.store.path(id), 'task.json'));
        return `${info.ino}:${info.mtimeMs}:${info.size}`;
      };
      try {
        // Sample the revision first. A rename during the read can only cause a redundant read,
        // never an old running snapshot paired with the new terminal revision.
        let seen = await revision();
        task = await this.store.read(id, waiting.conversationId);
        while (active(task.status)) {
          waiting.signal?.throwIfAborted();
          if (workerExited(task)) {
            task = await this.store.locked(async () => this.store.recoverTask(await this.store.read(id, waiting.conversationId)));
            continue;
          }
          const remaining = waiting.untilDone ? Infinity : end - performance.now();
          if (remaining <= 0) break;
          await changes.wait(Math.min(1000, remaining), waiting.signal);
          const current = await revision();
          if (current !== seen) { task = await this.store.read(id, waiting.conversationId); seen = current; }
        }
      } finally { changes.close(); }
    } else if (workerExited(task)) {
      task = await this.store.locked(async () => this.store.recoverTask(await this.store.read(id, waiting.conversationId)));
    }
    task = publicTurn(task);
    return {
      ...(await this.currentSummaries([task]))[0]!, ...this.resultNavigator.view(task, offset, limit, includeResult, sections, indexOffset),
      usage_reports: task.usageReports ?? null,
      record_path: this.store.records.path(task),
    };
  }

  async cancel(id: string, conversationId?: string, operator = false) {
    this.checkChild();
    return this.store.locked(async () => {
      const task = await this.store.recoverTask(await this.store.read(id, conversationId));
      if (!active(task.status)) return { ...summary(task), cancellation_requested: false };
      await this.store.checkControl(task.rootId, operator);
      if (task.privateTurn && !operator) throw new Error(ui('私聊轮次只能由用户停止。', 'Only the user can stop a private turn.'));
      // The durable marker covers cancellation before the worker installs signal handlers.
      await writeFile(join(this.store.path(id), 'cancel.request'), '', { mode: 0o600 });
      // Workers poll the marker; avoiding a signal here closes the startup race.
      return { ...summary(task), cancellation_requested: true };
    });
  }
}
