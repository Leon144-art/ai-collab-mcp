import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { providerIds, type Provider } from './platforms.js';
import type { TaskView } from './types.js';

export const viewMode = z.union([z.boolean(), z.literal('native'), z.literal('inline')]);
const schema = z.object({
  default: viewMode.optional(),
  providers: z.partialRecord(z.enum(providerIds), viewMode).optional(),
}).strict();

// Only new tasks without an override and explicit guidance queries read this
// small file. No watcher, polling, or extra reads in workers and result lookups.
async function readConfig(path: string) {
  if (!isAbsolute(path)) throw new Error('AI_COLLAB_VIEW_DEFAULTS_FILE must be an absolute path.');
  let file;
  try {
    file = await open(path, 'r');
    const info = await file.stat();
    if (!info.isFile() || info.size > 16 * 1024) throw new Error('Expected a file of at most 16 KiB.');
    return schema.parse(JSON.parse(await file.readFile('utf8')));
  } catch (error) {
    if (!file && (error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Cannot read view defaults at ${path}. Use default and/or providers (${providerIds.join(', ')}) with true, false, "native" or "inline", or set view for this task.`);
  } finally { await file?.close(); }
}

export async function viewDefaults(path?: string): Promise<Record<Provider, TaskView>> {
  const config = path === undefined ? {} : await readConfig(path);
  return Object.fromEntries(providerIds.map(provider => [
    provider, config.providers?.[provider] ?? config.default ?? false,
  ])) as Record<Provider, TaskView>;
}
