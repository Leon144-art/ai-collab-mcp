import { join } from 'node:path';
import { z } from 'zod';
import { publicRoot } from './history-bin.js';
import { providerIds } from './platforms.js';
import { recentRoots } from './recent.js';
import { queryTitle } from './replay-projects.js';
import { workerExited, type Store } from './store.js';
import { active, type Task } from './types.js';

const field = z.enum(['task_id','conversation_id','status','round','provider','model','title','created_at']);
const search = z.string().trim().min(1).max(128).optional();
export const queryFields = {
  status: z.enum(['active','starting','running','completed','failed','cancelled','timed_out']).optional(),
  provider: z.enum(providerIds).optional(), model: search, title: search,
  fields: z.array(field).min(1).max(field.options.length).optional(),
  count_only: z.boolean().optional(),
  limit: z.int().min(1).max(20).optional(),
  cursor: z.int().positive().optional(),
};
type Query = z.infer<z.ZodObject<typeof queryFields>> & { task_id?: string; conversation_id?: string };
type Row = Partial<Record<z.infer<typeof field>, string | number>>;
const contains = (text: string | undefined, match: string) => text?.toLowerCase().includes(match.toLowerCase());

// Never hydrate saved prompts, read result pages, or fall back to inventory().
export async function queryTasks(store: Store, q: Query, signal: AbortSignal) {
  const live = q.status === 'active' || q.status === 'starting' || q.status === 'running';
  if (q.count_only && q.fields) throw Error('Choose count_only or fields.');
  if (q.task_id !== undefined) {
    if (!q.fields || Object.keys(queryFields).some(key => key !== 'fields' && q[key as keyof Query] !== undefined))
      throw Error('With task_id, use fields alone.');
  } else if (q.conversation_id) throw Error('conversation_id requires task_id.');
  if (live && q.cursor) throw Error('Active tasks do not use a cursor.');

  const fields = q.fields ?? ['task_id','status','provider','title'];
  const rootOnly = !q.model && !q.status && (q.count_only || fields.every(key =>
    key === 'conversation_id' || key === 'title' || key === 'provider'));
  const tasks: Row[] = [];
  let incomplete = false, count = 0, next: number | undefined;
  const select = async (task: Task, root?: Task, matchedTitle?: string) => {
    if (!rootOnly && active(task.status) && workerExited(task)) { incomplete = true; return; }
    if (q.status && !(q.status === 'active' ? active(task.status) : task.status === q.status)) return;
    if (q.provider && task.provider !== q.provider) return;
    if (task.privateTurn && (!q.count_only || q.title || q.model)) { incomplete = true; return; }
    const model = task.reportedModel || task.model;
    if (q.model && !contains(model, q.model) && !contains(task.model, q.model)) return;
    const title = matchedTitle ?? (q.title || (!q.count_only && fields.includes('title'))
      ? await queryTitle(store, root ?? await publicRoot(store, task.rootId)) : undefined);
    if (q.title && !matchedTitle && !contains(title, q.title)) return;
    count++;
    if (q.count_only) return;
    const values = { task_id:task.id, conversation_id:task.rootId, status:task.status, round:task.round,
      provider:task.provider, model, title, created_at:task.createdAt };
    tasks.push(Object.fromEntries(fields.map(key => [key, values[key]])));
  };

  signal.throwIfAborted();
  if (q.task_id !== undefined) {
    await select(await store.read(q.task_id, q.conversation_id, false));
    if (!tasks[0]) throw Error('Task metadata unavailable.');
    return tasks[0];
  }
  if (live) {
    const ids = await store.activeCandidates();
    if (!ids) incomplete = true;
    for (const id of ids ?? []) {
      signal.throwIfAborted();
      try {
        const task = await store.readIfPresent(id, false);
        if (task) await select(task);
      } catch { incomplete = true; }
    }
    if (q.limit && tasks.length > q.limit) tasks.length = q.limit;
  } else {
    const page = await recentRoots(join(store.records.dir, 'README.md'), false, q.cursor)
      .catch(() => undefined);
    if (!page) incomplete = true;
    next = page?.next;
    for (const [id, after] of page?.roots ?? []) {
      signal.throwIfAborted();
      try {
        const root = await publicRoot(store, id);
        if (q.provider && q.provider !== root.provider) continue;
        // A title belongs to the conversation. Exclude unrelated roots before
        // resolving their newest turn, including legacy chains without hints.
        const title = q.title ? await queryTitle(store, root) : undefined;
        if (q.title && !contains(title, q.title)) continue;
        await select(rootOnly ? root : await store.displayTail(root, false, 8), root, title);
      } catch { incomplete = true; }
      if (count === q.limit) { next = after || undefined; break; }
    }
  }
  return { ...(q.count_only ? { count: incomplete ? null : count } : { tasks }),
    ...(next && { next_cursor: next }), ...(incomplete && { incomplete:true }) };
}
