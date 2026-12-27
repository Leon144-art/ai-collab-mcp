import { watch, type FSWatcher } from 'node:fs';

// Watch the directory: task.json is replaced atomically, so watching its inode loses later updates.
// The heartbeat also handles missed events, unsupported filesystems and workers that exit silently.
export class TaskChanges {
  private watcher?: FSWatcher;
  private changed = false;
  private wake?: () => void;

  constructor(directory: string, watchDirectory = watch) {
    const changed = () => { this.changed = true; this.wake?.(); };
    try {
      this.watcher = watchDirectory(directory, { persistent: false }, (_event, filename) => {
        if (filename === null || String(filename) === 'task.json') changed();
      });
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = undefined; changed(); });
    } catch { /* The heartbeat remains available when native watching cannot start. */ }
  }

  get watching() { return !!this.watcher; }

  async wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.changed) { this.changed = false; return; }
    await new Promise<void>((resolve, reject) => {
      const finish = (aborted = false) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.wake = undefined;
        this.changed = false;
        if (aborted) reject(signal?.reason ?? new Error('Waiting was aborted.'));
        else resolve();
      };
      const abort = () => finish(true);
      const timer = setTimeout(finish, milliseconds);
      this.wake = () => finish();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  close() { this.watcher?.close(); this.watcher = undefined; }
}
