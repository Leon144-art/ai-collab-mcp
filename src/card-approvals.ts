import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { diagnostic } from './diagnostics.js';
import { ui } from './locale.js';
import type { PermissionWarning } from './permissions.js';
import type { Task } from './types.js';

type Target = { id: string; root: string; anchor: string };
type Outcome = { status: 'cancelled' | 'failed'; task_id: string; error: string };
type Details = { text: string; warning?: PermissionWarning; recipient?: string; cwd?: string; paths?: Task['readPaths'] };
type Request = Target & {
  details: Details; expires: number; tokens: Map<string,string>;
  finish: (ok: boolean) => Promise<void>;
};
type Start = Target & { done: Promise<void>; outcome?: Outcome };

function ticket(id: string) {
  return {
    task_id: id, status: 'awaiting_approval' as const, view: 'inline' as const,
    view_hint: 'Show this task with show_collaboration unless its interactive card is syncing. Wait once with get_task. Do not resubmit.',
  };
}
export type ApprovalTicket = ReturnType<typeof ticket>;

// Per MCP connection. Nothing in the task store, replay, model response or worker
// is sufficient to approve a request. The host must isolate app-only metadata.
export class CardApprovals {
  private readonly pending = new Map<string, Request>();
  private readonly starts = new Map<string, Start>();
  private readonly ended = new Map<string, Outcome>();
  changed?: (root: string, anchor: string, message?: string) => void;

  constructor(readonly enabled: boolean, private readonly ttl = 90_000) {}

  private request(t: Target, details: Details, apply: (ok: boolean) => Promise<void>) {
    if (!this.enabled) throw Error(ui('需要支持交互卡片的可信客户端。','Approval requires a trusted interactive card host.'));
    if (this.pending.has(t.root) || this.pending.size >= 8) throw Error('Another approval is pending. Resolve it first.');
    const text = [details.recipient, details.cwd, details.text].join('\n');
    if ((!details.text && !details.paths?.length) || /[\r\n]/.test((details.recipient ?? '') + (details.cwd ?? '')) || text.length > 16_384 || /[\p{Cf}\p{Zl}\p{Zp}\p{Cc}]/u.test(text.replaceAll('\n','')))
      throw Error('Invalid approval details.');
    const expires = Date.now() + this.ttl;
    const req: Request = { ...t, details, expires, tokens: new Map(), finish: async ok => {
      if (this.pending.get(t.root) !== req) return;
      clearTimeout(timer);
      this.pending.delete(t.root); // Invalidate every card before the first await.
      await apply(ok && Date.now() < expires);
      this.changed?.(t.root, t.anchor, this.ended.get(t.id)?.error);
    }};
    const timer = setTimeout(() => void req.finish(false), this.ttl).unref();
    this.pending.set(t.root, req);
    this.changed?.(t.root, t.anchor);
    return req;
  }

  // Reserve an ID, not a turn or a worker. Only the original validated closure
  // may launch. The same ID becomes a normal task once the launch succeeds.
  offer(t: Target, details: Details, launch: () => Promise<unknown>) {
    if (this.starts.has(t.id) || this.ended.has(t.id)) throw Error('Request ID already used.');
    let complete!: () => void;
    const start: Start = { ...t, done: new Promise<void>(resolve => { complete = resolve; }) };
    this.request(t, details, async ok => {
      try {
        if (ok) await launch();
        else start.outcome = { task_id: t.id, status: 'cancelled', error: ui('申请被拒绝或已超时，未启动。','Declined or timed out. No turn started.') };
      } catch (error) {
        start.outcome = { task_id: t.id, status: 'failed', error: diagnostic(error) };
      } finally {
        this.starts.delete(t.id);
        if (start.outcome) {
          if (this.ended.size >= 32) this.ended.delete(this.ended.keys().next().value!);
          this.ended.set(t.id, start.outcome);
        }
        complete();
      }
    });
    this.starts.set(t.id, start);
    return ticket(t.id);
  }

  has(id: string) { return this.starts.has(id) || this.ended.has(id); }
  start(id: string) { return this.starts.get(id); }
  async status(id: string, seconds: number, signal: AbortSignal) {
    const start = this.starts.get(id);
    if (!start) return this.ended.get(id);
    if (!seconds) return ticket(id);
    const clock = new AbortController();
    const abort = AbortSignal.any([signal, clock.signal]);
    try {
      await Promise.race([start.done, delay(seconds * 1000, null, { signal: abort })]);
      return this.starts.has(id) ? ticket(id) : start.outcome;
    } finally { clock.abort(); }
  }
  async cancel(id: string, root?: string) {
    const start = this.starts.get(id);
    if (!start) return this.ended.get(id);
    if (root && root !== start.root) throw Error('Conversation mismatch.');
    const req = this.pending.get(start.root);
    if (req?.id === id) await req.finish(false);
    await start.done;
    return start.outcome;
  }

  metadata(root: string, anchor: string, key: string) {
    const req = this.pending.get(root);
    if (!req || anchor !== req.anchor || Date.now() >= req.expires) return;
    const token = req.tokens.get(key) ?? randomUUID();
    if (req.tokens.size >= 32 && !req.tokens.has(key)) req.tokens.delete(req.tokens.keys().next().value!);
    req.tokens.set(key, token);
    return { token, ...req.details, expires: req.expires };
  }

  async decide(root: string, anchor: string, key: string, token: string, ok: boolean) {
    const req = this.pending.get(root);
    if (!req || req.anchor !== anchor || !token || req.tokens.get(key) !== token || Date.now() >= req.expires)
      throw Error(ui('申请已失效。','Request no longer valid.'));
    await req.finish(ok);
    return { decided: true, error: this.ended.get(req.id)?.error };
  }

  // Only live review workers get an IPC pipe. A detached worker cannot mint
  // credentials or choose a different task. Losing its parent means denial.
  connect(child: ChildProcess, task: Task) {
    let active: { id: string; request: Request } | undefined;
    child.on('message', message => {
      const m = message as { id?: string; text?: string; cancel?: boolean };
      if (!m || typeof m.id !== 'string') return;
      const id = m.id;
      if (m.cancel) {
        if (active?.id === id) void active.request.finish(false);
        return;
      }
      const reply = (ok: boolean) => { if (child.connected) child.send({ id, ok }, () => {}); };
      if (active || typeof m.text !== 'string') return reply(false);
      try {
        const request = this.request({ id: task.id, root: task.rootId, anchor: task.id },
          { text: m.text, recipient: task.provider + ' / ' + task.model, cwd: task.cwd }, async ok => {
          active = undefined;
          reply(ok);
        });
        active = { id, request };
      } catch { reply(false); }
    });
    child.once('disconnect', () => void active?.request.finish(false));
    child.channel?.unref();
  }
}
