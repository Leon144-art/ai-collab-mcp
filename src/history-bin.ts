// Loaded only by the sidebar. A bin is per history scope. Raw and readable
// records stay on their respective filesystems, even across mounted volumes.
import { appendFile, lstat, mkdir, readdir, rename, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, eraseStaged, idPattern, manifest, updateIndex } from './history.js';
import { ui } from './locale.js';
import { active } from './types.js';

const bin = '.trash-v1';
const stale = () => Error(ui('会话或回收站已变化，请刷新后重试。', 'History changed. Refresh and try again.'));
const blocked = () => Error(ui('无法安全移动这段会话。请检查任务状态、待发消息和文件。', 'Cannot safely move this conversation. Check active turns, pending notes and local files.'));
const existing = (path: string) => lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
async function directory(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await existing(path);
  if (info && !info.isDirectory()) throw blocked();
  return !!info;
}
function checkId(id: string) {
  if (!idPattern.test(id)) throw stale();
}

export async function trashedRoots(store: Store) {
  const path = join(store.dir, bin);
  if (!await directory(path)) return [];
  return (await readdir(path)).filter(id => idPattern.test(id)).sort();
}

async function binStore(store: Store, root: string, create = false) {
  checkId(root);
  const raw = join(store.dir, bin), readable = join(store.records.dir, bin);
  if (raw === readable) throw blocked();
  await directory(raw, create);
  await directory(readable, create);
  const dest = new Store(join(raw, root), join(readable, root));
  if (!create) {
    if (!await directory(dest.dir)) throw stale();
    await directory(dest.records.dir);
  }
  return dest;
}

async function publicRoot(store: Store, root: string) {
  checkId(root);
  if (!await directory(store.path(root)) || !(await existing(join(store.path(root), 'task.json')))?.isFile()) throw blocked();
  const task = await store.read(root, root, false);
  if (task.privateTurn || task.round !== 1 || task.parentId) throw blocked();
  return task;
}

export async function trashEntry(store: Store, root: string) {
  return publicRoot(await binStore(store, root), root);
}

function setArchived(store: Store, root: string, archived: boolean) {
  return store.locked(async () => {
    const first = await publicRoot(store, root);
    const last = await store.displayTail(first, false);
    if (active(last.status) || last.notice || await store.owner(root)) throw blocked();
    await updateIndex(store, root, archived);
  });
}

async function inspect(source: Store, root: string, inBin: boolean) {
  const item = await manifest(source, root);
  if (item.first.privateTurn) throw blocked();
  if (inBin) {
    // Restoring and re-trashing the same files must invalidate a previous preview.
    const info = await lstat(source.dir);
    item.summary.confirmation += ':' + info.ino + ':' + info.birthtimeMs;
    // A foreign file must never be silently discarded on restore or purge.
    for (const dir of [source.dir, source.records.dir]) {
      const expected = new Set(item.folders.filter(f => dirname(f.path) === dir).map(f => basename(f.path)));
      if (!await directory(dir) || (await readdir(dir)).some(name => !expected.has(name))) throw blocked();
    }
  }
  return item;
}

async function transfer(store: Store, root: string, restoring: boolean, confirmation?: string) {
  await store.locked(async () => {
    const trash = await binStore(store, root, !restoring);
    const [source, dest] = restoring ? [trash, store] : [store, trash];
    const { summary, folders, retired, first } = await inspect(source, root, restoring);
    if (!restoring && confirmation !== summary.confirmation) throw stale();
    const made: string[] = [];
    try {
      if (!restoring) {
        for (const dir of [dest.dir, dest.records.dir]) {
          await mkdir(dir, { mode: 0o700 });
          made.push(dir);
        }
      } else {
        await directory(store.records.dir, true);
        const index = await existing(join(store.records.dir, 'README.md'));
        if (index && !index.isFile()) throw blocked();
        if (await existing(join(store.records.dir, root))) throw stale();
      }
      for (const folder of folders) {
        const readable = folder.path === join(source.records.dir, root);
        const target = join(readable ? dest.records.dir : dest.dir, basename(folder.path));
        if (await existing(target)) throw stale();
        await rename(folder.path, target);
        folder.destination = target;
      }
      if (restoring) await store.records.linkRoot(first);
      else {
        await appendFile(join(store.dir, '.closed-v1'), '\n' + retired.join('\n') + '\n', { mode: 0o600 });
        await updateIndex(store, root);
      }
    } catch (error) {
      for (const f of folders.reverse()) if (f.destination) await rename(f.destination, f.path);
      for (const dir of made) await rmdir(dir).catch(() => {});
      throw error;
    }
    if (restoring) {
      await rmdir(trash.dir);
      await rmdir(trash.records.dir);
    }
  });
}

// A trashed conversation is immutable. Validate the whole selection before
// detaching anything. Recheck each container identity under the launch lock;
// never hold that lock while inspecting all turns or deleting payloads.
async function purge(store: Store, entries: Map<string, string>, signal: AbortSignal) {
  const moves: { from: string; to: string; inode: number; created: number }[] = [];
  const folders = [];
  for (const [root, digest] of entries) {
    signal.throwIfAborted();
    const source = await binStore(store, root);
    const suffix = '.purge-' + randomUUID();
    for (const from of [source.dir, source.records.dir]) {
      const info = await lstat(from);
      moves.push({ from, to: from + suffix, inode: info.ino, created: info.birthtimeMs });
    }
    const item = await inspect(source, root, true);
    if (digest !== item.summary.confirmation) throw stale();
    for (const folder of item.folders) {
      folder.destination = join(dirname(folder.path) + suffix, basename(folder.path));
      folders.push(folder);
    }
  }
  await store.locked(async () => {
    let moved = 0;
    try {
      for (const m of moves) {
        signal.throwIfAborted();
        const info = await lstat(m.from);
        if (!info.isDirectory() || info.ino !== m.inode || info.birthtimeMs !== m.created) throw stale();
        await rename(m.from, m.to);
        moved++;
      }
    } catch (error) {
      for (const m of moves.slice(0, moved).reverse()) await rename(m.to, m.from);
      throw error;
    }
  });
  await eraseStaged(folders, moves.map(m => m.to));
}

type Action = 'trash' | 'purge' | 'empty';
type Ticket = { action: Action; expires: number; entries: Map<string, string> };
export type Change = { key: string; action: Action | 'archive' | 'unarchive' | 'restore' | 'confirm'; task?: string; token?: string };

// Only app metadata carries capabilities. A ticket binds one preview, expires
// lazily and is consumed before any await, including on a failed confirmation.
export class HistoryBin {
  private readonly tickets = new Map<string, Ticket>();
  constructor(private readonly store: Store) {}

  async change({ action, task, token }: Change, signal: AbortSignal) {
    const store = this.store;
    signal.throwIfAborted();
    if (action === 'confirm') {
      const ticket = token && this.tickets.get(token);
      if (!ticket || task) throw stale();
      this.tickets.delete(token!);
      if (Date.now() >= ticket.expires) throw stale();
      if (ticket.action === 'trash') {
        const [id, digest] = ticket.entries.entries().next().value!;
        await transfer(store, id, false, digest);
      } else await purge(store, ticket.entries, signal);
      return { done: ticket.action };
    }
    if (token || (action === 'empty' ? task : !task)) throw stale();
    if (action === 'archive' || action === 'unarchive' || action === 'restore') {
      if (action === 'restore') await transfer(store, task!, true);
      else await setArchived(store, task!, action === 'archive');
      return { done: action };
    }
    const ids = action === 'empty' ? await trashedRoots(store) : [task!];
    if (!ids.length) throw stale();
    const entries = new Map<string, string>();
    let bytes = 0, turns = 0, privateTurns = 0;
    for (const id of ids) {
      signal.throwIfAborted();
      const source = action === 'trash' ? store : await binStore(store, id);
      const { summary } = await inspect(source, id, action !== 'trash');
      entries.set(id, summary.confirmation);
      bytes += summary.bytes;
      turns += summary.turns;
      privateTurns += summary.private_turns;
    }
    const id = randomUUID();
    if (this.tickets.size >= 8) this.tickets.delete(this.tickets.keys().next().value!);
    this.tickets.set(id, { action, entries, expires: Date.now() + 90_000 });
    return { token: id, count: entries.size, bytes, turns, privateTurns };
  }
}
