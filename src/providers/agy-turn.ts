import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { object, string } from './protocol.js';

export function transcriptPath(home: string, id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Invalid native conversation ID.');
  return join(home, 'brain', id, '.system_generated/logs/transcript.jsonl');
}

export async function transcriptSize(path: string) {
  try { return (await stat(path)).size; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

// A resumed session can be large. Consume only complete new records since
// submission. Never copy raw native metadata, reasoning or account details.
export class AgyTurn {
  private seenUser = false;
  private answer?: { model: string; response: string };
  private offset: number;
  constructor(private input: string, private start: number) { this.offset = start; }

  async read(path: string) {
    const size = await transcriptSize(path);
    if (size < this.offset) throw new Error('Native transcript changed while reading this turn.');
    if (size === this.offset) return this.answer;
    if (size - this.start > 64 * 1024 * 1024) throw new Error('Native turn exceeded the stream limit.');
    const file = await open(path, 'r');
    try {
      let pending = '';
      const rows = file.createReadStream({ start: this.offset, end: size - 1, autoClose: false, encoding: 'utf8' });
      for await (const chunk of rows) {
        pending += chunk;
        let end: number;
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          this.offset += Buffer.byteLength(line) + 1;
          if (line.trim()) this.accept(line);
        }
        if (pending.length > 8 * 1024 * 1024) throw new Error('Native record exceeded the event limit.');
      }
      return pending.trim() ? undefined : this.answer;
    } finally { await file.close(); }
  }

  private accept(line: string) {
    let row;
    try { row = object(JSON.parse(line)); }
    catch { throw new Error('Invalid native transcript record.'); }
    if (!row) throw new Error('Unexpected native transcript record.');
    const content = string(row.content);
    if (row.type === 'USER_INPUT') {
      if (this.seenUser || row.source !== 'USER_EXPLICIT' || row.status !== 'DONE'
        || !content?.startsWith('<USER_REQUEST>\n' + this.input + '\n</USER_REQUEST>')) {
        throw new Error('Native request did not match this turn. No answer was adopted.');
      }
      this.seenUser = true;
    }
    if (!this.seenUser) return;
    this.answer = undefined;
    const model = string(row.model);
    if (row.status === 'DONE' && row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE'
      && model && content?.trim() && !(Array.isArray(row.tool_calls) && row.tool_calls.length)) {
      this.answer = { model, response: content };
    }
  }
}
