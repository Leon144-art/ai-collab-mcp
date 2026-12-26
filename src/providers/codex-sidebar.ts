import { join } from 'node:path';
import { Store } from '../store.js';
import { redactText } from '../diagnostics.js';
import { modelLabel } from '../model-label.js';
import type { Task } from '../types.js';

export function sidebarTitle(task: Task, receiver?: string) {
  if (task.sessionName) return task.sessionName;
  const from = modelLabel(task.initiatorModel);
  const to = modelLabel(receiver ?? task.model);
  const direction = from && to ? ' · ' + from + ' → ' + to : '';
  // Keep space for a readable topic even with very long custom model IDs.
  const suffix = direction.length <= 60 ? direction : '';
  const topic = redactText(task.prompt.slice(0, 512)).split(/[\r\n\p{Zl}\p{Zp}]/u, 1)[0]!
    .replace(/[\p{Cf}\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim() || '协作';
  const limit = Math.min(42, 80 - suffix.length);
  return (topic.length <= limit ? topic : topic.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…') + suffix;
}

// One short setup per new thread. Resume must preserve a user's moves and renames.
export function sidebar(task: Task, threadId: string, model: string, stateDir: string) {
  const name = '协作';
  const status: NonNullable<Task['sidebar']> = task.sidebar = {};
  const pending = new Map<string, (result?: Result) => void>();
  type Result = { data?: { name: string; id: string }[]; nextCursor?: string; section?: { id: string } };
  let sequence = 0;
  let closed = false;
  return {
    accept(id: string, result?: Result) { pending.get(id)?.(result); },
    close() { closed = true; for (const reply of pending.values()) reply(); },
    async apply(write: (line: string) => void) {
      const deadline = performance.now() + 3000;
      function call(method: string, params: object) {
        return new Promise<Result>((resolve, reject) => {
          const id = 'sidebar-' + ++sequence;
          const left = deadline - performance.now();
          if (closed || left <= 0) { reject(new Error()); return; }
          const timer = setTimeout(() => pending.get(id)?.(), left);
          pending.set(id, result => {
            clearTimeout(timer);
            pending.delete(id);
            if (result) resolve(result);
            else reject(new Error());
          });
          write(rpc(id, method, params));
        });
      }
      async function find() {
        let cursor: string | undefined, match: string | undefined;
        for (let page = 0; page < 10; page++) {
          const result = await call('threadSection/list', { limit: 100, cursor });
          if (!Array.isArray(result.data)) throw new Error();
          for (const row of result.data) {
            if (row?.name !== name) continue;
            if (match || !row.id) throw new Error('Multiple sidebar sections named 协作.');
            match = row.id;
          }
          if (!result.nextCursor) return match;
          cursor = result.nextCursor;
        }
        throw new Error();
      }
      async function group() {
        // The native API permits duplicate names. Serialize only first creation across
        // workers sharing a state directory, never hold the task launch lock here.
        const sectionId = await find() ?? await new Store(join(stateDir, '.codex-sidebar')).locked(async () =>
          await find() ?? (await call('threadSection/create', { name })).section?.id);
        if (!sectionId) throw new Error();
        await call('thread/section/move', { threadId, sectionId });
        status.grouped = true;
      }
      const title = sidebarTitle(task, model);
      const [naming, grouping] = await Promise.allSettled([call('thread/name/set', { threadId, name: title }), group()]);
      if (naming.status === 'fulfilled') status.title = title;
      else status.warning = 'Could not set the sidebar title.';
      if (grouping.status === 'rejected') {
        status.grouped = false;
        status.warning = [status.warning, 'Could not uniquely resolve or move to the collaboration section.'].filter(Boolean).join(' ');
      }
    },
  };
}

export function rpc(id: string, method: string, params: object) {
  return JSON.stringify({ id, method, params }) + '\n';
}
