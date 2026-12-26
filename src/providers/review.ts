import type { ControlUpdate } from '../session-controls.js';
import type { Task } from '../types.js';
import { ui } from '../locale.js';

export type Confirm = (task: Task, text: string, signal: AbortSignal) => Promise<boolean>;
const confirm: Confirm = async (task, text, signal) => process.env.AI_COLLAB_CARD_REVIEW === '1'
  ? (await import('../worker-approval.js')).askCard(task, text, signal)
  : (await import('../local-dialog.js')).approveAction(task, text, signal);

// Each worker owns one turn. Only keep an abort handle during an actual prompt.
// The worker revalidates cancellation and policy before sending a prepared reply.
export function reviewer(task: Task, ask = confirm) {
  let active: { id: unknown; abort: AbortController } | undefined;
  return {
    cancel(id?: unknown) {
      if (active && (id === undefined || active.id === id)) active.abort.abort();
    },
    request(id: unknown, detail: string | (() => Promise<string>), reply: (ok: boolean) => string, recheck?: () => Promise<void>): ControlUpdate {
      if (active) return { event: {}, send: reply(false) };
      const abort = new AbortController();
      active = { id, abort };
      return { event: { progress: ui('等待本机审批', 'Waiting for local approval') }, prepare: async () => {
        try {
          const text = typeof detail === 'string' ? detail : await detail();
          const allowed = !!text && !abort.signal.aborted && await ask(task, text, abort.signal);
          if (allowed && !abort.signal.aborted && recheck) await recheck();
          return abort.signal.aborted ? '' : reply(allowed);
        } catch { return abort.signal.aborted ? '' : reply(false); }
        finally { active = undefined; }
      } };
    },
  };
}
