import { ui } from './locale.js';
import { diagnostic } from './diagnostics.js';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { continuationBlock, type Manager } from './manager.js';
import { approvalOptions, type PermissionRequest } from './permissions.js';
import { platformDescription } from './platforms.js';
import type { InlineEvent } from './inline-server.js';
import { modelReport, publicTurn, sourceLabel, sourceOf } from './routing.js';
import { actionTitle } from './inline-format.js';
import { restoreTools } from './task-details.js';
import { failureLabel, inspectTurn, traceSummary } from './view-data.js';
import { TaskChanges } from './task-wait.js';
import { active, type Task } from './types.js';
import { hasBaselineShell } from './task-capabilities.js';
import { readDraft } from './permission-draft.js';
import { page, readPreview } from './inline-preview.js';

type Preview = Awaited<ReturnType<Manager['previewCardTurn']>> & { request?: PermissionRequest; draftId?: string };
interface Card {
  pane?: boolean;
  preview?: { id: string; permissions: Preview };
  reloadPermissions?: boolean;
  configuring?: boolean;
  root: string;
  input: boolean;
  waiting?: AbortController;
  pending?: AbortController;
  liveTask?: string;
  stopping?: string;
  busy?: boolean;
  note?: string;
  noteTask?: string;
  transient?: boolean;
  version: number;
  lastInserts?: { revision: string; count: number };
}

const limit = 32;
const target = (t: Task) => ({ conversationId: t.rootId, taskId: t.id, round: t.round });

// The token is delivered in the tool result's UI metadata only. It scopes a
// card to one conversation, never authenticates a human or grants operator rights.
export class InlineCards {
  private readonly cards = new Map<string, Card>();
  constructor(private readonly manager: Manager, live = false) {
    if (live && manager.approvals) manager.approvals.changed = (root, anchor, message) => {
      for (const c of this.cards.values()) if (c.input && c.root === root) {
        if (message) this.notify(c, anchor, message);
        else { c.version++; c.waiting?.abort(); }
      }
    };
  }

  disconnect(key: string) {
    const card = this.cards.get(key);
    if (!card?.pane) return;
    this.cards.delete(key);
    card?.waiting?.abort();
  }

  approval(key: string, id: string) {
    const c = this.cards.get(key);
    if (c?.input) return this.manager.approvals?.metadata(c.root, id, key);
  }

  async openReference(key: string, id: string, href: string, root: string, signal: AbortSignal) {
    const card = this.cards.get(key);
    if (!card) throw Error('Unknown card');
    const task = await this.manager.store.read(id, card.root, false);
    if (task.privateTurn || task.status !== 'completed' || !task.result) throw Error('No public answer');
    const { openReference } = await import('./open-reference.js');
    await openReference(root, task.cwd, task.result, href, signal);
  }

  async attach(key: string, id: string, input: boolean | 'replay', pane = false) {
    const { store } = this.manager;
    const pending = !pane && input !== 'replay' && this.manager.approvals?.start(id);
    if (pending && pending.anchor === id) {
      this.bind(key, id, input === true);
      return { id, rootId: id, round: 1, status: 'awaiting_approval', initiatorModel: undefined };
    }
    const anchor = await store.read(pending ? pending.anchor : id, undefined, false);
    if ((input === 'replay' || pane) && anchor.privateTurn) throw new Error(ui('私聊请使用独立交互入口。', 'Use the private interaction window for private turns.'));
    const t = await store.displayTail(anchor, input !== 'replay');
    if (t.privateTurn) throw new Error(ui('私聊请使用独立交互入口。', 'Use the private interaction window for private turns.'));
    if (pane && anchor.id !== t.rootId) throw Error('Select the conversation root');
    this.bind(key, t.rootId, input === true, pane);
    return t;
  }

  private bind(key: string, root: string, input: boolean, pane = false) {
    if (this.cards.size >= limit) {
      const old = [...this.cards].find(([, c]) => !c.busy && !c.configuring && !c.pending && !c.waiting);
      if (!old) throw new Error(ui('打开的卡片过多。', 'Too many open cards.'));
      this.cards.delete(old[0]);
    }
    this.cards.set(key, { root, input, pane, version: 0 });
  }

  private async revision(task: string, c: Card) {
    const info = await stat(join(this.manager.store.path(task), 'task.json'));
    return [task, info.ino, info.mtimeMs, info.size, c.version].join('/');
  }

  private async snapshot(c: Card, id: string, revision: string, offset = 0, withPrompt = false, previous?: string,
    request?: { offset?: number; folded?: boolean; pages?: number }) {
    const t = publicTurn(await this.manager.store.read(id, c.root, withPrompt));
    const running = active(t.status);
    const canSend = c.input && !t.privateTurn && !t.continuedBy && t.sessionPolicy !== 'single-use'
      && (running || ((t.status === 'completed' || t.status === 'failed') && !continuationBlock(t)));
    // Attach, manual refresh or a sibling's save. Never poll the policy or draft on deltas.
    let permissions;
    if (canSend && !offset && revision && (withPrompt || c.reloadPermissions)) {
      c.reloadPermissions = false;
      const [next, draft] = await Promise.all([
        this.manager.previewCardTurn(t).catch(() => undefined),
        readDraft(this.manager.store, id),
      ]);
      c.preview = next && { id, permissions: { ...next, draftId: draft?.id } };
      permissions = next ? {
        draft: draft ?? {}, defaults: next.defaults, provider: t.provider, access: next.access, currentAccess: t.access,
        available: platformDescription(t.provider).optional_task_capabilities,
        approval: approvalOptions(t.provider, t.appServer, t.agyAcp),
        mode: next.approvalMode ?? 'deny', currentMode: t.approvalMode ?? 'deny',
        context: t.contextMode, nativeShell: hasBaselineShell(t.provider),
        current: t.capabilities ?? [], domains: t.shellNetworkDomains ?? [],
        tools: next.capabilities, nextDomains: next.shellNetworkDomains,
      } : { blocked: true };
    }
    // An acknowledgement changes the transcript once. Don't retransmit the
    // whole set on each subsequent delta. A full refresh always restores it.
    let interjections = t.interjections;
    if (offset) interjections = undefined;
    else if (revision && interjections) {
      const count = interjections.length;
      if (previous && c.lastInserts?.revision === previous && c.lastInserts.count === count) interjections = undefined;
      c.lastInserts = { revision, count };
    }
    // Only a live snapshot can arm Stop. History, pagination and read-only
    // bindings never move its target, even when they show the same turn.
    const canStop = !!revision && !offset && c.input && running && !t.privateTurn && !t.continuedBy;
    if (revision && !offset) c.liveTask = canStop ? id : undefined;
    const body = t.privateTurn ? '' : running ? t.preview || '' : t.result || '';
    const total = running && !t.privateTurn ? t.previewLength ?? body.length : body.length;
    // A sync cursor belongs only to an active preview. Always restart from the
    // authoritative first page when a provider finalizes or replaces its text.
    const delta = running && previous && request?.offset && request.offset <= total ? request.offset : 0;
    const start = offset || delta;
    const end = delta && request?.folded ? start :
      Math.min(total, (Math.floor(start / page) + (request?.pages ?? 1)) * page);
    let text = body.slice(start, end);
    if (running && end > page && start < end) {
      try { text += await readPreview(this.manager.store.path(id), Math.max(page, start), end); }
      catch {
        // Finalization can remove the temporary tail between the two reads.
        if (await this.revision(id, c) === revision) throw Error('Preview unavailable. Refresh after completion.');
      }
    }
    return {
      revision, id, round: t.round, previous: t.parentId ?? null, next: t.continuedBy, status: t.status,
      redacted: t.privateTurn || undefined,
      trace: t.privateTurn ? null : traceSummary(t),
      model: t.reportedModel || t.model || t.provider, sender: sourceLabel(t), senderKind: sourceOf(t),
      canSend, permissions, canStop: canStop || undefined, stopping: (canStop && c.stopping === id) || undefined,
      canSteer: canSend && running && !!t.steerKey || undefined,
      interjections,
      noticeId: canSend && revision && !offset && t.notice && t.noticeFromCard ? t.noticeId ?? t.id : undefined,
      pending: !!c.pending, busy: !!c.busy, note: c.noteTask === id ? c.note : undefined,
      transient: c.noteTask === id && c.transient || undefined,
      prompt: withPrompt ? t.prompt.slice(0, 2048) : undefined, promptClipped: withPrompt && t.prompt.length > 2048,
      progress: t.progress?.slice(0, 200), error: t.error?.slice(0, 500),
      text, total, offset, delta: delta || undefined,
    };
  }

  // Only walk adjacent, reciprocal links in the card's conversation. Paging
  // is independent of the subscription and never changes the message target.
  private async history(c: Card, anchor: string, backwards: boolean, signal: AbortSignal) {
    const start = await this.manager.store.read(anchor, c.root, false);
    let cursor = backwards ? start.parentId : start.continuedBy;
    let adjacent = start.id;
    let round = start.round;
    const turns = [];
    while (cursor && turns.length < 4) {
      signal.throwIfAborted();
      const row = await this.snapshot(c, cursor, '', 0, true);
      if ((backwards ? row.next : row.previous) !== adjacent || row.round !== round + (backwards ? -1 : 1)) {
        throw new Error(ui('会话轮次不连续，已停止加载。', 'Missing turns. Loading stopped.'));
      }
      turns.push(row);
      round = row.round;
      adjacent = cursor;
      cursor = backwards ? row.previous ?? undefined : row.next;
    }
    return { turns };
  }

  private async inspect(c: Card, id: string, part: string, index?: number) {
    const { store } = this.manager;
    const t = await store.read(id, c.root, part === 'request');
    if (t.privateTurn) throw new Error(ui('私聊详情仅在本人入口显示。', 'Private details are only available in the private interaction window.'));
    if (part === 'request') return { prompt: t.prompt, ...inspectTurn(t, part) };
    if (part === 'usage') return { reports: t.usageReports ?? [] };
    if (part === 'runtime') {
      const { provider, cwd, access, contextMode, sessionPolicy, requestedModel, model, reportedModel, effort,
        capabilities, startedAt, finishedAt, firstEventMs, executionMs, exitCode, timeoutSeconds } = t;
      return { modelReport: modelReport(t), includesCardNotice: t.includesCardNotice, provider, cwd, access, contextMode, sessionPolicy, requestedModel, model, reportedModel, effort,
        capabilities, startedAt, finishedAt, firstEventMs, executionMs, exitCode, timeoutSeconds };
    }
    if (part === 'files') {
      await restoreTools(store.path(id), t, true);
      return inspectTurn(t, part);
    }
    const tools = t.trace?.tools ?? [];
    if (part === 'tools') return { tools: tools.map(event => {
      const { name, status, atMs, finishedMs, truncated, input } = event;
      return { name, status, atMs, finishedMs, truncated, reason: failureLabel(event),
        title: input && input.length < 512 ? actionTitle(name,input) : undefined };
    }) };
    const tool = index === undefined ? undefined : tools[index];
    if (part !== 'tool' || !tool || !t.trace) throw new Error(ui('工具记录不存在。', 'Tool record unavailable.'));
    // Restore only the selected event, never transfer the whole payload log.
    t.trace.tools = [tool];
    await restoreTools(store.path(id), t);
    return { input: tool.input, output: tool.output, truncated: tool.truncated, reason: failureLabel(tool) };
  }

  async handle(e: InlineEvent, signal: AbortSignal) {
    const c = this.cards.get(e.key);
    if (!c) throw new Error(ui('卡片已断开，请重新打开协作卡片。', 'Card disconnected. Reopen the collaboration card.'));
    signal.throwIfAborted();
    if ('defaults' in e && e.action !== 'defaults') throw Error('Invalid defaults action.');
    if (e.action === 'defaults') {
      if (!e.defaults || !c.input || !c.preview?.permissions.defaults || c.preview.id !== e.task ||
          Object.keys(e).some(k => !['key','task','action','draft_id','defaults'].includes(k)))
        throw Error(ui('请打开当前实时卡片修改模型偏好。','Use the current interactive card to change model defaults.'));
      return { defaults: await this.manager.saveCardDefaults({taskId:e.task,conversationId:c.root},e.draft_id,e.defaults) };
    }
    if (e.action === 'configure') {
      if (!c.input || c.busy || c.configuring || c.pending || c.stopping === e.task || c.preview?.id !== e.task ||
          Object.keys(e).some(k => !['key','task','action','draft_id','permissions'].includes(k)))
        throw Error(ui('请刷新当前实时卡片并核对下轮权限。', 'Refresh the live card and review next-turn permissions.'));
      c.configuring = true;
      try {
        const saved = await this.manager.saveCardPermissions({ taskId: e.task, conversationId: c.root }, e.draft_id, e.permissions);
        if (c.preview?.id === e.task) c.preview.permissions.draftId = saved.draft_id;
        for (const other of this.cards.values()) {
          if (other === c || !other.input || other.preview?.id !== e.task) continue;
          other.reloadPermissions = true;
          other.version++;
          other.waiting?.abort();
        }
        return saved;
      } finally { c.configuring = false; }
    }
    if (e.action === 'stop') {
      if (!c.input || c.liveTask !== e.task || Object.keys(e).some(k => k !== 'key' && k !== 'task' && k !== 'action'))
        throw new Error(ui('只能停止当前卡片正在运行的公开轮次。', 'Only the active public turn on this card can be stopped.'));
      if (c.stopping === e.task) return { requested: true };
      // Manager rechecks the exact task, conversation and operator under the
      // launch lock. Never follow a continuation on behalf of a delayed click.
      const { cancellation_requested: requested } = await this.manager.cancel(e.task, c.root);
      if (requested) {
        for (const card of this.cards.values()) {
          if (card.root !== c.root || card.liveTask !== e.task) continue;
          card.stopping = e.task;
          card.pending?.abort();
          card.pending = undefined;
          this.notify(card, e.task, '');
        }
      }
      return { requested };
    }
    if (e.action === 'allow' || e.action === 'deny') {
      if (!c.input || !e.token || !this.manager.approvals) throw Error('Invalid approval.');
      return this.manager.approvals.decide(c.root, e.task, e.key, e.token, e.action === 'allow');
    }
    if (e.action === 'send' || e.action === 'withdraw' || e.action === 'clear') {
      if (e.permissions && (e.action !== 'send' || e.steer || e.silent)) throw Error('Only a new recipient turn can request permissions.');
      if (!c.input || c.busy || c.configuring || c.stopping === e.task) throw new Error(ui('本卡片不可发送或正在投递。', 'Input is disabled or delivery is in progress.'));
      if (e.action === 'withdraw') {
        if (!c.pending) throw new Error(ui('没有待撤回的插话。', 'No message to withdraw.'));
        c.pending.abort();
        c.pending = undefined;
        this.notify(c, e.task, ui('已撤回，未发送。', 'Withdrawn before sending.'));
      } else {
        if (c.pending) throw new Error(ui('请先核对排队状态。', 'Check the queue first.'));
        if (e.steer && (e.silent || e.action !== 'send')) throw new Error(ui('同轮插话只能指定接收方回答。', 'Only the recipient can respond during the current turn.'));
        c.busy = true;
        try {
          if (e.action === 'clear') {
            if (!e.notice_id) throw new Error(ui('请先核对待同步消息。', 'Check the pending note first.'));
            await this.manager.withdrawCardNote({ taskId: e.task, conversationId: c.root }, e.notice_id);
            this.notify(c, e.task, ui('已撤回接收方的待同步消息。', 'Withdrew the note for the recipient.'));
          } else {
            if (!e.prompt) throw new Error(ui('请先核对插话内容。', 'Check the message first.'));
            if (e.steer) {
              const t = await this.manager.store.read(e.task, c.root, false);
              this.notify(c, t.id, await this.manager.steer(target(t), e.prompt, 'card', signal), true);
            } else await this.submit(c, e.task, e.prompt, !!e.silent, signal, e.permissions);
          }
        } finally { c.busy = false; c.version++; }
      }
      return { note: c.note, transient: c.transient, pending: !!c.pending };
    }

    const { store } = this.manager;
    if (e.action === 'earlier' || e.action === 'later') return this.history(c, e.task, e.action === 'earlier', signal);
    if (e.action === 'more') {
      const rev = await this.revision(e.task, c);
      if (!e.offset || e.offset % page) throw new Error(ui('无效的正文位置。', 'Invalid text offset.'));
      return this.snapshot(c, e.task, rev, e.offset, false, undefined, e);
    }
    if (e.action !== 'sync') return this.inspect(c, e.task, e.action, 'index' in e ? e.index : undefined);
    // A first turn awaiting permission has no directory, transcript or worker yet.
    if (c.root === e.task && this.manager.approvals?.has(e.task)) {
      const status = await this.manager.approvals.status(e.task, e.revision === 'approval' ? 12 : 0, signal);
      if (status) return { waiting: true, error: 'error' in status ? status.error : undefined };
    }
    if (e.revision === 'approval') e = { ...e, revision: undefined };
    // History and detail reads must not interrupt the live subscription.

    const controller = new AbortController();
    c.waiting?.abort();
    c.waiting = controller;
    const watcher = e.revision ? new TaskChanges(store.path(e.task)) : undefined;
    try {
      let rev = await this.revision(e.task, c);
      if (watcher && rev === e.revision) {
        // Keep headroom under the card's 25 s RPC timeout. A healthy native
        // watcher still wakes immediately on a new turn, even in idle mode.
        const waiting = AbortSignal.any([signal, controller.signal]);
        const started = performance.now();
        const budget = () => e.idle && watcher.watching ? 20_000 : Math.min(e.wait_ms ?? 12_000, 12_000);
        let remaining = budget();
        do {
          await watcher.wait(remaining, waiting).catch(error => {
            if (!controller.signal.aborted || signal.aborted) throw error;
          });
          rev = await this.revision(e.task, c);
          // A delayed directory event may describe the revision already sent.
          // Keep the original deadline instead of opening another host RPC.
          remaining = Math.floor(started + budget() - performance.now());
        } while (rev === e.revision && !waiting.aborted && remaining > 0);
        if (rev === e.revision) return { unchanged: true };
      }
      return await this.snapshot(c, e.task, rev, 0, !e.revision, e.revision, e);
    } finally {
      watcher?.close();
      if (c.waiting === controller) c.waiting = undefined;
    }
  }

  private notify(c: Card, id: string, note: string, transient = false) {
    c.transient = transient || undefined;
    c.noteTask = id;
    c.note = note || undefined;
    c.version++;
    c.waiting?.abort();
  }

  private async apply(c: Card, t: Task, prompt: string, preview: Preview | undefined, signal: AbortSignal) {
    if (!preview) {
      await this.manager.noteFromCard(target(t), prompt);
      this.notify(c, t.id, ''); // Derive saved state from the turn, including changes on other cards.
    } else {
      const next = await this.manager.continueFromCard(target(t), prompt, preview, preview.request, signal);
      if (next.status === 'awaiting_approval') {
        this.notify(c, t.id, ui('等待卡片确认。','Waiting for card approval.'));
        return;
      }
      this.notify(c, next.task_id, ui(`已启动第 ${t.round + 1} 轮。`, `Started turn ${t.round + 1}.`), true);
    }
  }

  private async submit(c: Card, id: string, prompt: string, silent: boolean, signal: AbortSignal, request?: PermissionRequest) {
    const t = await this.manager.store.read(id, c.root, false);
    if (t.privateTurn || t.continuedBy || t.sessionPolicy === 'single-use') throw new Error(ui('请核对最新公开轮次。', 'Check the latest public turn.'));
    signal.throwIfAborted();
    const preview = !silent && c.preview?.id === id ? { ...c.preview.permissions, request } : undefined;
    if (!silent && !preview) throw new Error(ui('请刷新并核对下轮权限。', 'Refresh and review permissions for the next turn.'));
    if (!active(t.status)) return this.apply(c, t, prompt, preview, signal);
    if (silent && t.notice) throw new Error(ui('已有待同步消息。', 'A note is already pending.'));
    await this.manager.modelPolicy.assertAllowed(t.provider, t.model);
    await this.manager.store.checkControl(t.rootId);
    signal.throwIfAborted();
    if (c.stopping === id) throw new Error(ui('正在停止本轮。','Stopping this turn.'));
    const ticket = new AbortController();
    c.pending = ticket;
    this.notify(c, t.id, silent ? ui('已排队，成功结束后存为下轮补充。', 'Queued. The note will be saved if this turn succeeds.') : ui('已排队，当前轮成功结束后发送。', 'Queued. The message will be sent if this turn succeeds.'));
    // Do not hold the launch lock while waiting. A competing continuation
    // invalidates this target, never retarget a queued message automatically.
    void this.deliver(c, t, prompt, preview, ticket);
  }

  private async deliver(c: Card, task: Task, prompt: string, preview: Preview | undefined, ticket: AbortController) {
    try {
      const result = await this.manager.get(task.id, undefined, undefined, 0, false, undefined, undefined,
        { untilDone: true, signal: ticket.signal, conversationId: c.root });
      if (c.pending !== ticket) return;
      c.pending = undefined;
      c.busy = true;
      if (!('status' in result) || result.status !== 'completed') throw new Error(ui('原轮未成功。', 'The previous turn did not succeed.'));
      await this.apply(c, task, prompt, preview, ticket.signal);
    } catch (e) {
      if (!ticket.signal.aborted) this.notify(c, task.id, ui('排队已停止。', 'Queue stopped. ') + diagnostic(e));
    } finally {
      if (c.pending === ticket) c.pending = undefined;
      if (!ticket.signal.aborted) c.busy = false;
    }
  }
}
