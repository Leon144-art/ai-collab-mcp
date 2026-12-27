import { ui } from './locale.js';
import { diagnostic } from './diagnostics.js';
import { appendFile, mkdir, mkdtemp, open, opendir, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { active, type Task } from './types.js';
import { assertConversation } from './routing.js';
import { restoreMaterial, saveMaterial, ToolPayloads } from './task-details.js';
import { Records } from './records.js';

const taskIdPattern = /^[a-f0-9-]{36}$/;
const recoveryReadBatchSize = 8;
const duplicateRequest = 'This request ID is already reserved. Check get_task with that ID instead of resending.';
const closedRow = /^([a-f0-9-]{36}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)$/;

function hasCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException).code ?? '');
}

export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function workerExited(task: Task): boolean {
  return active(task.status) && (task.workerPid ? !alive(task.workerPid) : Date.now() - Date.parse(task.createdAt) > 15_000);
}

export class Store {
  readonly records: Records;
  private readonly payloads = new WeakMap<Task, ToolPayloads | null>();
  private readonly recorded = new Map<string, Task['status']>();
  constructor(readonly dir: string, conversationsDir = join(dir, 'conversations')) { this.records = new Records(conversationsDir); }

  path(id: string): string {
    if (!taskIdPattern.test(id)) throw new Error('Invalid task ID.');
    return join(this.dir, id);
  }

  async init(): Promise<void> { await mkdir(this.dir, { recursive: true, mode: 0o700 }); }

  async readIfPresent(id: string, material = true): Promise<Task | undefined> {
    try {
      const task = JSON.parse(await readFile(join(this.path(id), 'task.json'), 'utf8')) as Task;
      if (task?.id !== id || typeof task.createdAt !== 'string' ||
        !(active(task.status) || ['completed', 'failed', 'timed_out', 'cancelled'].includes(task.status))) throw new SyntaxError();
      return material && task.storedMaterial ? await restoreMaterial(this.path(id), task) : task;
    }
    catch (error) {
      if (hasCode(error, 'ENOENT')) return undefined;
      if (error instanceof SyntaxError) throw new SyntaxError(`Invalid task record: ${id}. Cannot verify task state.`);
      throw error;
    }
  }

  async read(id: string, conversationId?: string, material = true): Promise<Task> {
    const task = await this.readIfPresent(id, material);
    if (!task) throw new Error(`Task not found: ${id}`);
    assertConversation(task, conversationId);
    return task;
  }

  // A sparse, disposable hint. Publication follows a successful launch. It is
  // never consulted for authorization, continuation, or the contents of a turn.
  async checkpoint(task: Task) {
    const path = join(this.path(task.rootId), '.tail-v1');
    const temp = path + '.' + randomUUID();
    try {
      await writeFile(temp, task.id, { flag: 'wx', mode: 0o600 });
      await rename(temp, path);
    } catch { await rm(temp, { force: true }).catch(() => {}); }
  }

  async displayTail(anchor: Task, saveHint = true, maxSteps = Infinity) {
    if (!anchor.continuedBy) return anchor;
    const root = anchor.rootId;
    const read = async (id: string) => {
      const row = await this.readIfPresent(id, false);
      if (!row || row.rootId !== root || !Number.isSafeInteger(row.round)) throw new Error('Invalid conversation link.');
      return row;
    };
    let cursor = anchor;
    try {
      const hint = await readFile(join(this.path(root), '.tail-v1'), 'utf8');
      if (!taskIdPattern.test(hint)) throw new Error('Invalid checkpoint.');
      const candidate = await read(hint);
      if (candidate.round > anchor.round && candidate.parentId) {
        const parent = await read(candidate.parentId);
        if (parent.continuedBy === hint && parent.round + 1 === candidate.round) cursor = candidate;
      }
    } catch { /* Missing, stale or foreign hints fall back to the selected chain. */ }
    const start = cursor.round;
    while (cursor.continuedBy) {
      if (cursor.round - start >= maxSteps) throw new Error('Conversation checkpoint too old.');
      const next = await read(cursor.continuedBy);
      if (next.parentId !== cursor.id || next.round !== cursor.round + 1) throw new Error('Invalid conversation link.');
      cursor = next;
    }
    // Older installations have no hint. Pay for the walk only on first open.
    if (saveHint && cursor.round - start >= 8) await this.checkpoint(cursor);
    return cursor;
  }

  async write(task: Task, mode: 'create' | 'update' | 'links' = 'update'): Promise<void> {
    const dir = this.path(task.id);
    // An existing path (including a symlink or interrupted creation) cannot
    // be claimed by a new launch, even with a caller-supplied request ID.
    try { await mkdir(dir, { recursive: mode !== 'create', mode: 0o700 }); }
    catch (error) {
      if (mode === 'create' && hasCode(error, 'EEXIST')) throw new Error(duplicateRequest);
      throw error;
    }
    if (mode === 'create') await saveMaterial(dir, task);
    // Snapshot before yielding. CLI events can still arrive during a progress write.
    const snapshot = { ...task };
    if (task.storedMaterial) {
      snapshot.prompt = '';
      delete snapshot.context;
    }
    if (task.captureDetails && task.trace?.tools?.length && mode === 'update' && !task.trace.tools.some(t => t.spans)) {
      if (!this.payloads.has(task)) this.payloads.set(task, new ToolPayloads());
      const writer = this.payloads.get(task);
      if (writer) {
        try { snapshot.trace = await writer.snapshot(dir, task); }
        catch {
          // A partial append is never referenced. Keep this and later writes inline.
          this.payloads.set(task, null);
        }
      }
    }
    const temp = join(dir, `task.${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(snapshot) + '\n', { mode: 0o600 });
    if (mode !== 'links' && (task.status === 'starting' || !active(task.status)) && this.recorded.get(task.id) !== task.status) {
      try {
        await this.records.write(task);
        if (this.recorded.size >= 128) this.recorded.delete(this.recorded.keys().next().value!);
        this.recorded.set(task.id, task.status);
      } catch (error) {
        // A display copy must not fail model work or overwrite the canonical task.
        console.error(`Readable record could not be updated for ${task.id}: ${diagnostic(error)}`);
      }
    }
    await rename(temp, join(dir, 'task.json'));
  }

  private async clearLock(lock: string, owner?: string): Promise<void> {
    if (owner) {
      try { await unlink(join(lock, owner)); }
      catch (error) { if (!hasCode(error, 'ENOENT', 'ENOTDIR')) throw error; }
    }
    try { await rmdir(lock); }
    catch (error) { if (!hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR')) throw error; }
  }

  private async recoverLock(lock: string): Promise<void> {
    try {
      const [owner] = await readdir(lock);
      if (!owner || !alive(Number(owner.split('-')[0]))) await this.clearLock(lock, owner);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return;
      if (!hasCode(error, 'ENOTDIR')) throw error;
      // Recover locks left by the previous file-based implementation.
      try {
        const handle = await open(lock, 'r');
        try {
          const info = await handle.stat();
          if (!info.isFile() || Date.now() - info.mtimeMs <= 30_000) return;
          const data = await handle.readFile('utf8');
          let pid: number | undefined;
          try { pid = (JSON.parse(data) as { pid?: number } | null)?.pid; } catch { /* incomplete lock */ }
          if (!pid || !alive(pid)) await unlink(lock);
        } finally { await handle.close(); }
      } catch (legacyError) {
        if (!hasCode(legacyError, 'ENOENT', 'EISDIR', 'EPERM')) throw legacyError;
      }
    }
  }

  // Rename installs a nonempty directory atomically. A stale reclaimer can only
  // remove its old owner's marker and an empty directory, never a new owner's lock.
  async locked<T>(action: () => Promise<T>): Promise<T> {
    await this.init();
    const lock = join(this.dir, '.lock');
    const candidate = await mkdtemp(join(this.dir, '.lock-'));
    const owner = `${process.pid}-${randomUUID()}`;
    let acquired = false;
    try {
      await writeFile(join(candidate, owner), '', { mode: 0o600 });
      for (let attempt = 0; attempt < 250; attempt++) {
        try {
          await rename(candidate, lock);
          acquired = true;
          break;
        } catch (error) {
          if (!hasCode(error, 'ENOTEMPTY', 'EEXIST', 'ENOTDIR', 'EISDIR', 'EPERM')) throw error;
          await this.recoverLock(lock);
          await delay(20);
        }
      }
      if (!acquired) throw new Error('Task store is busy. Retry shortly.');
      return await action();
    } finally {
      if (acquired) await this.clearLock(lock, owner);
      else await rm(candidate, { force: true, recursive: true });
    }
  }

  // A disposable hint, never used for admission. Publish once under the launch
  // lock from the inventory already obtained there. No per-event/exit writes.
  async recordActive(id: string, running: Task[]) {
    const file = join(this.dir, '.active-v1');
    const temp = file + '.' + randomUUID();
    try {
      await writeFile(temp, [id, ...running.map(t => t.id)].join('\n'), { flag: 'wx', mode: 0o600 });
      await rename(temp, file);
    } catch {
      await Promise.all([temp, file].map(path => unlink(path).catch(() => {})));
    }
  }

  async activeCandidates(): Promise<string[] | undefined> {
    const file = await open(join(this.dir, '.active-v1'), 'r').catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error;
    });
    if (file) {
      try {
        // Eight slots, 36 bytes per ID plus separators. Reject oversized hints.
        const { buffer, bytesRead } = await file.read(Buffer.alloc(8 * 37));
        const ids = buffer.toString('utf8', 0, bytesRead).split('\n');
        return ids.length <= 8 && ids.every(id => taskIdPattern.test(id)) ? [...new Set(ids)] : undefined;
      } finally { await file.close(); }
    }
    // New / pre-upgrade stores only. Never bootstrap by scanning old history.
    const dir = await opendir(this.dir, { bufferSize: 16 }).catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error;
    });
    const ids: string[] = [];
    if (dir) {
      let seen = 0;
      for await (const entry of dir) {
        if (++seen > 16) return;
        if (entry.isDirectory() && taskIdPattern.test(entry.name)) ids.push(entry.name);
        if (ids.length > 8) return;
      }
    }
    return ids;
  }

  private async taskIds() {
    return (await readdir(this.dir, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && taskIdPattern.test(entry.name)).map(entry => entry.name);
  }

  private async visit(ids: string[], accept: (task: Task) => void, unreadable?: Set<string>) {
    for (let offset = 0; offset < ids.length; offset += recoveryReadBatchSize) {
      const batch = ids.slice(offset, offset + recoveryReadBatchSize);
      const reads = await Promise.allSettled(batch.map(id => this.readIfPresent(id)));
      for (const [index, read] of reads.entries()) {
        if (read.status === 'rejected') {
          if (!unreadable) throw read.reason;
          unreadable.add(batch[index]!);
        } else if (read.value) accept(await this.recoverTask(read.value));
      }
    }
  }

  async recover(): Promise<Task[]> {
    const tasks: Task[] = [];
    await this.visit(await this.taskIds(), task => tasks.push(task));
    return tasks;
  }

  // Called under the admission lock after inventory recovered stopped workers.
  // A first attachment reserves its ID only until it stops or confirms the ID.
  async managesSession(provider: Task['provider'], session: string): Promise<boolean> {
    const ids = await this.taskIds();
    for (let i = 0; i < ids.length; i += recoveryReadBatchSize) {
      const batch = ids.slice(i, i + recoveryReadBatchSize);
      const turns = await Promise.all(batch.map(id => this.readIfPresent(id, false)));
      if (turns.some(t => t?.provider === provider && (
        t.sessionId?.toLowerCase() === session ||
        ((active(t.status) || t.round > 1) && t.resumeSessionId?.toLowerCase() === session)
      ))) return true;
    }
    return false;
  }

  // A stopped UUID is never reused. Only remember its creation time, never trust
  // cached permissions, links or answers. Unknown IDs (including older clients'
  // tasks) are always inspected under the shared lock before admitting work.
  async inventory(latest = 0, requestId?: string) {
    const file = join(this.dir, '.closed-v1');
    const [ids, rows] = await Promise.all([this.taskIds(), readFile(file, 'utf8').catch(() => '')]);
    const dates = new Map<string, string>();
    for (const row of rows.split('\n')) {
      const match = closedRow.exec(row);
      if (match) dates.set(match[1]!, match[2]!);
    }
    // Checked under the same lock as the first write. Never reuse a retired
    // ID, even if its directory was removed but the closed index still has it.
    if (requestId && dates.has(requestId)) throw new Error(duplicateRequest);
    const running: Task[] = [];
    const unreadable = new Set<string>();
    const newlyClosed: string[] = [];
    await this.visit(ids.filter(id => !dates.has(id)), task => {
      if (active(task.status)) running.push(task);
      else newlyClosed.push(`${task.id} ${task.createdAt}`);
      dates.set(task.id, task.createdAt);
    }, latest ? unreadable : undefined);
    if (newlyClosed.length) {
      // A partial append is ignored on the next pass. Cache failures cannot lose tasks.
      await appendFile(file, '\n' + newlyClosed.join('\n') + '\n', { mode: 0o600 }).catch(() => {});
    }
    if (!latest) return { tasks: running };
    const tasks: Task[] = [];
    const sorted = ids.filter(id => dates.has(id)).sort((a, b) => dates.get(b)!.localeCompare(dates.get(a)!));
    for (let offset = 0; offset < sorted.length && tasks.length < latest;) {
      const batch = sorted.slice(offset, offset + latest - tasks.length);
      await this.visit(batch, task => tasks.push(task), unreadable);
      offset += batch.length;
    }
    return { tasks, ...(unreadable.size ? { unreadable_count: unreadable.size, unreadable_ids: [...unreadable].slice(0, 5) } : {}) };
  }

  // Read under the launch lock. A queue belongs to a live process. Explicit
  // takeover survives a crash until the user releases it, even after restart.
  async owner(root: string) {
    let value: string;
    try { value = await readFile(join(this.path(root), 'operator'), 'utf8'); }
    catch (error) { if (hasCode(error, 'ENOENT')) return; throw error; }
    const { pid, held } = JSON.parse(value);
    if (!Number.isSafeInteger(pid) || pid <= 0 || typeof held !== 'boolean') throw new Error('Invalid control record.');
    if (held || alive(pid)) return { pid: Number(pid), held };
  }

  async checkControl(root: string, operator = false, reclaim = false) {
    const owner = await this.owner(root);
    if (owner && !(operator && (owner.pid === process.pid || (reclaim && !alive(owner.pid))))) {
      throw new Error(owner.held ? ui('用户已在另一处接管会话。', 'The user has taken control elsewhere.')
        : ui('用户已有排队消息，请等待或先撤回。', 'A user message is queued. Wait or withdraw it first.'));
    }
    return owner;
  }

  async setControl(root: string, mode: 'take' | 'queue' | 'release') {
    const path = join(this.path(root), 'operator');
    if (mode === 'release') return rm(path, { force: true });
    const tmp = path + '.' + randomUUID();
    await writeFile(tmp, JSON.stringify({ pid: process.pid, held: mode === 'take' }), { mode: 0o600 });
    await rename(tmp, path);
  }

  async recoverTask(task: Task): Promise<Task> {
    if (workerExited(task)) {
      task.status = 'failed';
      task.error = 'Worker exited before reporting a result. The task was not retried automatically.';
      task.finishedAt = new Date().toISOString();
      delete task.preview;
      const hasTail = task.previewLength !== undefined;
      delete task.previewLength;
      await this.write(task);
      if (hasTail) await unlink(join(this.path(task.id), 'preview.bin')).catch(() => {});
    }
    return task;
  }
}
