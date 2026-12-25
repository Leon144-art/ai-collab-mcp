import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Task, ToolRecord } from './types.js';

// Publish immutable request material before the atomic task.json rename.
// Small requests stay inline. A continuation always has its own directory.
export async function saveMaterial(dir: string, task: Task) {
  if (task.prompt.length + (task.context?.length ?? 0) <= 8192) return;
  const { id, prompt, context } = task;
  await writeFile(join(dir, 'material.json'), JSON.stringify({ id, prompt, context }), { flag:'wx', mode:0o600 });
  task.storedMaterial = true;
}

export async function restoreMaterial(dir: string, task: Task) {
  if (!task.storedMaterial) return task;
  const data = JSON.parse(await readFile(join(dir, 'material.json'), 'utf8'));
  if (data?.id !== task.id || typeof data.prompt !== 'string' ||
      (data.context !== undefined && typeof data.context !== 'string')) throw new SyntaxError('Invalid request material.');
  task.prompt = data.prompt;
  task.context = data.context;
  return task;
}

type Field = 'input' | 'output';
type Span = [number, number];
type Saved = { text: string; span: Span };
const fields = ['input','output'] as const;

// Only the owning worker writes tool payloads. One immutable span per field
// bounds the log even if a provider repeatedly revises the same output.
// A revised field stays inline and takes precedence over its original span.
export class ToolPayloads {
  private bytes = 0;
  private readonly saved = new WeakMap<ToolRecord, Partial<Record<Field, Saved>>>();

  async snapshot(dir: string, task: Task) {
    const trace = task.trace!;
    const chunks: Buffer[] = [];
    const offset = this.bytes;
    const tools = trace.tools!.map(tool => {
      const row = { ...tool };
      for (const field of fields) {
        const text = tool[field];
        if (!text || text.length < 512) continue;
        const cache = this.saved.get(tool) ?? {};
        let stored = cache[field];
        if (!stored) {
          // JSON strings round-trip even unpaired surrogates.
          const chunk = Buffer.from(JSON.stringify(text));
          if (this.bytes + chunk.length > 2 * 1024 * 1024) continue;
          stored = cache[field] = { text, span: [this.bytes, chunk.length] };
          this.saved.set(tool, cache);
          this.bytes += chunk.length;
          chunks.push(chunk);
        }
        if (stored.text === text) {
          (row.spans ??= {})[field] = stored.span;
          delete row[field];
        }
      }
      return row;
    });
    const snapshot = { ...trace, tools };
    if (chunks.length) await appendFile(join(dir,'tools.bin'), Buffer.concat(chunks), {
      flag: offset === 0 ? 'wx' : 'a', mode:0o600,
    });
    return snapshot;
  }
}

export async function restoreTools(dir: string, task: Task, inputsOnly = false) {
  const tools = task.trace?.tools;
  if (!tools?.some(t => t.spans?.input || (!inputsOnly && t.spans?.output))) return;
  const data = await readFile(join(dir, 'tools.bin'));
  for (const tool of tools) {
    if (!tool.spans) continue;
    for (const field of fields) {
      const span = tool.spans[field];
      if (!span || (inputsOnly && field === 'output')) continue;
      const [start, size] = span;
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(size) ||
          size < 2 || start + size > data.length) throw new SyntaxError('Invalid tool payload.');
      const value = JSON.parse(data.toString('utf8', start, start + size));
      if (typeof value !== 'string') throw new SyntaxError('Invalid tool payload.');
      tool[field] = value;
    }
    delete tool.spans;
  }
}
