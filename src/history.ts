// Shared by the local CLI and the on-demand sidebar history controls.
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdtemp, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { active, type Task } from './types.js';
import { Store } from './store.js';
export { Store };

export const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const taskFiles = new Set(['task.json', '.next-permissions.json', '.replay-v1.json', 'worker.log', 'tools.bin', 'preview.bin', 'material.json', 'cancel.request', 'operator', '.tail-v1', 'view.sock']);
type Folder = { path: string; files: string[]; destination?: string };

export async function manifest(store: Store, root: string) {
  const digest = createHash('sha256');
  if (!idPattern.test(root) || store.dir === store.records.dir) throw Error('Invalid history location.');
  let bytes = 0;
  const folders: Folder[] = [];
  async function inspect(path: string, names: Set<string>, optional = false) {
    const stat = await lstat(path).catch(e => {
      if (optional && e.code === 'ENOENT') return;
      throw e;
    });
    if (!stat) return;
    if (!stat.isDirectory()) throw new Error('Expected a local history directory, not a link.');
    const files = (await readdir(path)).sort();
    digest.update(JSON.stringify([path, stat.ino, files]));
    for (const name of files) {
      const info = await lstat(join(path, name));
      if (!names.has(name) || !(info.isFile() || (name === 'view.sock' && info.isSocket()))) {
        throw new Error('Unexpected file or link in conversation. Review the directory before cleanup.');
      }
      if (info.isFile() && info.nlink === 1) bytes += info.size;
      digest.update(JSON.stringify([info.ino, info.size, info.mtimeMs]));
    }
    folders.push({ path, files });
  }

  const copies = new Set(['README.md']);
  const retired: string[] = [];
  const seen = new Set<string>();
  let id: string | undefined = root;
  let previous: string | undefined;
  let first: Task | undefined;
  let privateTurns = 0;
  while (id) {
    if (!idPattern.test(id) || seen.has(id)) throw new Error('Invalid conversation chain.');
    seen.add(id);
    await inspect(store.path(id), taskFiles);
    const task = await store.read(id, root, false);
    if (task.round !== seen.size || task.parentId !== previous || (task.continuedBy !== undefined && !idPattern.test(task.continuedBy))) {
      throw new Error('Conversation links do not match. Nothing removed.');
    }
    if (Number.isNaN(Date.parse(task.createdAt)) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(task.createdAt)) {
      throw new Error('Invalid task timestamp.');
    }
    if (active(task.status) || (task.notice && !task.continuedBy)) throw new Error('Active task or pending notice. Finish or withdraw it first.');
    if (id === root) {
      await store.checkControl(root);
      first = task;
    }
    if (task.privateTurn) privateTurns++;
    copies.add(basename(store.records.path(task)));
    retired.push(task.id + ' ' + task.createdAt);
    previous = id;
    id = task.continuedBy;
  }
  await inspect(join(store.records.dir, root), copies, true);
  if (!first) throw Error('Missing conversation root.');
  const summary = { conversation_id: root, created_at: first.createdAt, turns: seen.size, private_turns: privateTurns,
    bytes, state_dir: store.dir, records_dir: store.records.dir, confirmation: digest.digest('hex').slice(0, 20) };
  return { summary, folders, retired, first };
}

export const archiveMarker = ' <!-- ai-collab:archived -->';

// A sidebar archive keeps the native and MCP chains intact. The CLI's offline
// --archive still removes the entry and detaches the chain.
export async function updateIndex(store: Store, root: string, archived?: boolean) {
  const path = join(store.records.dir, 'README.md');
  const info = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!info) {
    if (archived !== undefined) throw Error('Missing conversation index.');
    return;
  }
  if (!info.isFile()) throw new Error('Invalid conversation index.');
  const text = await readFile(path, 'utf8');
  const lines = text.split('\n');
  const match = (line: string) => /^- \[.*\]\(([a-f0-9-]{36})\/README\.md\)/.exec(line)?.[1] === root;
  const kept = lines.filter(line => !match(line));
  if (archived !== undefined) {
    const entry = lines.find(match)?.trimEnd();
    if (!entry || entry.endsWith(archiveMarker) === archived) throw Error('Conversation index changed.');
    const line = archived ? entry + archiveMarker : entry.slice(0, -archiveMarker.length);
    if (!kept.at(-1)) kept.pop();
    kept.push(line, '');
  }
  const filtered = kept.join('\n');
  if (filtered === text) return;
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, filtered, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}

export async function cleanup(store: Store, root: string, mode?: string, confirmation?: string) {
  if (!idPattern.test(root) || (mode !== undefined && mode !== '--archive' && mode !== '--delete')) {
    throw new Error('Use a full conversation ID and preview first.');
  }
  if (store.dir === store.records.dir) throw new Error('Raw and readable records need separate directories.');
  // A preview is read-only. The mutation rechecks the whole chain under the launch lock.
  if (!mode) return { ...(await manifest(store, root)).summary, action: 'preview' };
  await lstat(store.path(root));
  const result = await store.locked(async () => {
    const { summary, folders, retired } = await manifest(store, root);
    if (summary.confirmation !== confirmation) throw new Error('Preview is stale or belongs to another conversation. Preview again.');
    // Stage on the same filesystems. No partially deleted conversation is visible to a new launch.
    const staged: string[] = [];
    try {
      const raw = await mkdtemp(join(store.dir, '.removed-' + root + '-'));
      staged.push(raw);
      for (const folder of folders) {
        const readable = folder.path === join(store.records.dir, root);
        const staging = readable ? await mkdtemp(join(store.records.dir, '.removed-' + root + '-')) : raw;
        if (readable) staged.push(staging);
        const destination = join(staging, basename(folder.path));
        await rename(folder.path, destination);
        folder.destination = destination;
      }
      // Retain ID reservations even if no inventory query ran after the last turn.
      await appendFile(join(store.dir, '.closed-v1'), '\n' + retired.join('\n') + '\n', { mode: 0o600 });
      await updateIndex(store, root);
      return { summary, staged, folders };
    } catch (e) {
      for (const f of folders.reverse()) if (f.destination) await rename(f.destination, f.path);
      for (const path of staged) await rmdir(path).catch(() => {});
      throw e;
    }
  });
  if (mode === '--archive') return { ...result.summary, action: 'archived', locations: result.staged };
  await eraseStaged(result.folders, result.staged);
  return { ...result.summary, action: 'deleted' };
}

export async function eraseStaged(folders: Folder[], staged: string[]) {
  // Delete only inventoried files, outside the shared lock. Never recursively erase user additions.
  try {
    for (const folder of folders) {
      for (const file of folder.files) await unlink(join(folder.destination!, file));
      await rmdir(folder.destination!);
    }
    for (const path of staged) await rmdir(path);
  } catch {
    throw new Error('History detached, deletion incomplete. Inspect: ' + staged.join(', '));
  }
}
