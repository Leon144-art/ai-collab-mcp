import { constants } from 'node:fs';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { Task } from './types.js';

export const page = 8192;
const tailFile = 'preview.bin';

// Offset units match JS slices. Keep only page one in task.json. Extra text is
// appended on the existing progress tick, never once per incoming token.
export class InlinePreview {
  private pending = '';
  private file?: FileHandle;
  private failed = false;
  constructor(private readonly dir: string) {}
  add(task: Task, delta: string) {
    if (this.failed) return false;
    const room = page - (task.preview?.length ?? 0);
    if (room) task.preview = (task.preview ?? '') + delta.slice(0, room);
    if (delta.length > room) this.pending += delta.slice(room);
    return true;
  }
  async flush(task: Task) {
    if (!this.pending) return;
    const text = this.pending;
    this.pending = '';
    try {
      this.file ??= await open(join(this.dir, tailFile), 'wx', 0o600);
      await this.file.writeFile(text, 'utf16le');
      task.previewLength = (task.previewLength ?? page) + text.length;
    } catch {
      // A preview failure must not discard the provider's authoritative result.
      this.failed = true;
      this.pending = '';
    }
  }
  async dispose() {
    if (!this.file) return;
    await this.file.close().catch(() => {});
    await unlink(join(this.dir, tailFile)).catch(() => {});
  }
}

export async function readPreview(dir: string, from: number, end: number) {
  if (end <= from) return '';
  const file = await open(join(dir, tailFile), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.allocUnsafe((end - from) * 2);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, (from - page) * 2);
    if (bytesRead !== bytes.length) throw Error('Incomplete preview.');
    return bytes.toString('utf16le');
  } finally { await file.close(); }
}
