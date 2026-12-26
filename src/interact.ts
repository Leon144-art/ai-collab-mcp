import { ui } from './locale.js';
import { diagnostic } from './diagnostics.js';
import { z } from 'zod';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { selection, sessionOptions } from './operator-session.js';
import { Manager } from './manager.js';
import { settingsFromEnv } from './settings.js';
import { assertTurn, type TurnTarget } from './routing.js';
import { active, type Task } from './types.js';

const target = z.strictObject({ conversationId: z.uuid(), taskId: z.uuid(), round: z.int().positive() });
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('options'), target }),
  z.strictObject({ action: z.literal('levels'), target, model: selection.shape.model }),
  z.strictObject({ action: z.literal('new'), target, choice: selection.extend({ prompt: z.string().trim().min(1).max(100000) }) }),
  z.strictObject({ action: z.literal('compact'), target, focus: z.string().trim().max(4000).optional(), confirm: z.literal(true) }),
  z.strictObject({ action: z.literal('steer'), target, prompt: z.string().trim().min(1).max(4000) }),
  z.strictObject({ action: z.enum(['send', 'queue']), target, prompt: z.string().trim().min(1).max(100000), direct: z.boolean() }),
  z.strictObject({ action: z.enum(['withdraw', 'take', 'stop', 'clear']), target }),
  z.strictObject({ action: z.literal('release'), target, acknowledgeHistory: z.boolean() }),
  z.strictObject({ action: z.literal('notify'), targets: z.array(target).min(1).max(8), prompt: z.string().trim().min(1).max(4000) }),
]);
type Action = z.infer<typeof input>;
type Delivery = Extract<Action, { action: 'send' | 'queue' }>;
type Panel = { tracking?: string; status?: string; queued?: string; held?: boolean; notice?: string; restricted?: boolean };
type Update = (root: string, state: Panel) => void;

// This module is loaded only by the foreground operator command. Its set of
// conversations grows only through explicit new-session actions in this window.
export async function createInteraction(ids: string[], emit: Update, attach: (id: string) => Promise<unknown>) {
  let opening = 0;
  const manager = new Manager(settingsFromEnv());
  manager.checkChild();
  if (!ids.length || ids.length > 8) throw new Error('npm run interact -- <task-id> [task-id …] (1–8)');
  const { store } = manager;
  const panels = new Map<string, Panel>();
  const busy = new Set<string>();
  const pending = new Map<string, Delivery>();
  for (const id of ids) {
    const { rootId } = await store.read(id);
    store.path(rootId);
    panels.set(rootId, { held: (await store.owner(rootId))?.held ?? false });
  }

  function update(root: string, delta: Panel) {
    const panel = panels.get(root)!;
    Object.assign(panel, delta);
    emit(root, panel);
  }

  async function checked(t: TurnTarget, reclaim = false) {
    const task = await store.read(t.taskId, t.conversationId);
    assertTurn(task, t);
    if (task.continuedBy) throw new Error(ui('会话已进入下一轮，请重新核对。', 'The conversation has advanced. Check the latest turn.'));
    await store.checkControl(task.rootId, true, reclaim);
    return task;
  }

  async function deliver(request: Delivery) {
    const report = await manager.continueFromUser(request.target, request.prompt, request.direct);
    if (report.status === 'awaiting_approval') throw Error('Unexpected pending card in private interaction.');
    panels.get(request.target.conversationId)!.tracking = report.task_id;
    return ui(`第 ${report.round} 轮已在本机启动，等待平台结果。`, `Turn ${report.round} started locally. Awaiting a reply.`);
  }

  async function freeQueue(root: string) {
    await store.locked(async () => {
      const owner = await store.owner(root);
      if (owner?.pid === process.pid && !owner.held) await store.setControl(root, 'release');
    });
  }

  // Reuse the existing tail watcher. No polling, timers or saved prompt.
  // Claim the queue slot synchronously before awaiting the launch lock.
  function observe(task: Task) {
    const root = task.rootId;
    if (!panels.has(root)) return;
    const panel = panels.get(root)!;
    const restricted = !!task.privateTurn && !task.sharedAgain;
    if (panel.restricted !== restricted || panel.notice !== task.notice) {
      update(root, { restricted, notice: task.notice });
    }
    if (panel.tracking && !active(task.status) && task.id === panel.tracking) {
      const outcome = task.status === 'completed' ? (task.operation === 'compact' ? ui('已确认压缩', 'compaction confirmed') : ui('已收到回复', 'reply received')) : task.status === 'cancelled' ? ui('已停止', 'stopped')
        : task.status === 'timed_out' ? ui('超时', 'timed out') : ui('执行失败', 'failed');
      update(root, { tracking: undefined, status: ui(`第 ${task.round} 轮${outcome}。`, `Turn ${task.round} · ${outcome}.`) });
    }
    const job = pending.get(root);
    if (!job || (job.target.taskId === task.id && active(task.status))) return;
    pending.delete(root);
    update(root, { queued: undefined, status: ui('正在复核目标与模型许可…', 'Checking target and model permissions…') });
    busy.add(root);
    const result = job.target.taskId === task.id && !task.continuedBy && task.status === 'completed'
      ? deliver(job).catch(error => ui('排队已停止。', 'Queue stopped. ') + diagnostic(error))
      : Promise.resolve(ui('目标变化或原轮未成功，已停止排队。', 'Queue stopped. The target changed or the previous turn failed.'));
    void result.then(async status => {
      try { await freeQueue(root); }
      catch { status += ui(' 请重开交互入口并核对控制权。', ' Reopen the interaction window and check who has control.'); }
      busy.delete(root);
      update(root, { status });
    });
  }

  async function edit(t: TurnTarget, action: Action) {
    const root = t.conversationId;
    if (action.action === 'withdraw') {
      if (pending.get(root)?.target.taskId !== t.taskId || pending.get(root)?.target.round !== t.round) {
        throw new Error(ui('没有可撤回的排队消息，请核对本轮状态。', 'No queued message to withdraw. Check this turn.'));
      }
      pending.delete(root);
      await freeQueue(root);
      return ui('已撤回，未发送。', 'Withdrawn before sending.');
    }
    if (pending.has(root)) throw new Error(ui('请先撤回排队的消息。', 'Withdraw the queued message first.'));
    if (action.action === 'compact') {
      const report = await manager.compactFromUser(t, action.focus);
      panels.get(root)!.tracking = report.task_id;
      return ui('已启动原生压缩，等待平台确认。', 'Native compaction requested. Awaiting confirmation.');
    }
    if (action.action === 'steer') return manager.steer(t, action.prompt, 'user');
    if (action.action === 'send') return deliver(action);
    if (action.action === 'stop') {
      const task = await checked(t);
      if (!(await manager.cancel(task.id, root, true)).cancellation_requested) return ui('该轮已结束。', 'This turn has ended.');
      panels.get(root)!.tracking = task.id;
      return ui('已请求停止，等待确认。', 'Stop requested. Awaiting confirmation.');
    }
    return store.locked(async () => {
      const task = await checked(t, action.action === 'take' || action.action === 'release');
      switch (action.action) {
        case 'take':
          await store.setControl(root, 'take');
          update(root, { held: true });
          return ui('已接管后续操作，当前生成不受影响。', 'You control future turns. The current reply will continue.');
        case 'release':
          if (task.privateTurn && !task.sharedAgain) {
            if (active(task.status) || !action.acknowledgeHistory) throw new Error(ui('请等待私聊结束并确认原生历史共享风险。', 'Wait for the private turn to finish and acknowledge the risk of sharing native history.'));
            task.sharedAgain = true;
            await store.write(task, 'links');
          }
          await store.setControl(root, 'release');
          update(root, { held: false, restricted: false });
          return ui('后续操作已交还。', 'Control released.');
        case 'queue':
          if (!active(task.status) || task.sessionPolicy === 'single-use') throw new Error(ui('仅可为运行中的可续接会话排队。', 'Queuing requires an active, resumable session.'));
          if (task.privateTurn && !action.direct) throw new Error(ui('私聊上下文尚未交还。', 'Control of the private session has not been released.'));
          await manager.modelPolicy.assertAllowed(task.provider, task.model);
          if (!(await store.owner(root))?.held) await store.setControl(root, 'queue');
          pending.set(root, action);
          return ui('本机排队，当前轮成功结束后复核并发送。', 'Queued locally. The message will be checked and sent if this turn succeeds.');
        case 'notify':
        case 'clear':
          if (active(task.status) || task.sessionPolicy === 'single-use' || (task.privateTurn && !task.sharedAgain)) {
            throw new Error(ui('请先结束当前轮并确认可公开续聊。', 'End the current turn and confirm that public follow-ups are allowed.'));
          }
          if (action.action === 'notify' && task.notice) throw new Error(ui('已有待同步消息，请先撤回。', 'Withdraw the pending note first.'));
          delete task.noticeFromCard;
          delete task.noticeId;
          task.notice = action.action === 'notify' ? action.prompt : undefined;
          await store.write(task, 'links');
          update(root, { notice: task.notice });
          return task.notice ? ui('已保存，随下一轮公开请求附送，不单独唤起模型。', 'Saved for the next public turn. No model was started.') : ui('已撤回待同步消息。', 'Pending note withdrawn.');
      }
    });
  }

  async function act(t: TurnTarget, action: Action) {
    const root = t.conversationId;
    if (!panels.has(root) || busy.has(root)) throw new Error(ui('目标未授权或操作尚未结束。', 'Target not authorized or action still in progress.'));
    if (action.action === 'options') return sessionOptions(manager, await checked(t));
    if (action.action === 'levels') {
      const task = await checked(t);
      await manager.modelPolicy.assertAllowed(task.provider, action.model);
      return manager.modelConfiguration.efforts(task.provider, action.model);
    }
    busy.add(root);
    try {
      if (action.action === 'new') {
        if (panels.size + opening >= 8) throw new Error(ui('当前窗口已达到 8 个会话的上限。', 'This window already has 8 sessions.'));
        opening++;
        try {
          const report = await manager.startFromUser(t, action.choice);
          const id = report.task_id;
          panels.set(id, { tracking: id });
          try { await attach(id); }
          catch { return { root: id, status: ui('已启动，页面未能连接。请用任务 ID 重新打开，勿重复发送。', 'Started but could not connect. Reopen by task ID. Do not resend.'), detached: true }; }
          return { root: id, status: ui('已启动独立会话。', 'Separate session started.') };
        } finally { opening--; }
      }
      const status = await edit(t, action);
      update(root, { status, queued: pending.get(root)?.target.taskId });
      return { root, status };
    } finally { busy.delete(root); }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Content-Type', 'application/json');
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 610000) throw new Error(ui('消息过长。', 'Message too long.'));
        chunks.push(chunk);
      }
      const parsed = input.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (!parsed.success) throw new Error(ui('请核对操作、目标与消息长度。', 'Check the action, target and message length.'));
      const action = parsed.data;
      if (action.action !== 'notify') return res.end(JSON.stringify(await act(action.target, action)));
      const roots = new Set(action.targets.map(t => t.conversationId));
      if (roots.size !== action.targets.length || [...roots].some(root => !panels.has(root))) throw new Error(ui('目标重复或未授权。', 'Duplicate or unauthorized target.'));
      const results = [];
      for (const t of action.targets) {
        try { results.push(await act(t, action)); }
        catch (error) { results.push({ root: t.conversationId, error: diagnostic(error) }); }
      }
      res.end(JSON.stringify({ results }));
    } catch (error) {
      res.writeHead(409).end(JSON.stringify({ error: diagnostic(error) }));
    }
  }
  return { store, panels, observe, handle };
}
