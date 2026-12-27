import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ui } from './locale.js';
import { permissionSchema, type PermissionRequest } from './permissions.js';
import type { Store } from './store.js';

// A request, never an authorization. Keep it outside the worker's changing snapshot.
// Binding it to a single parent prevents a retry, another thread or a later turn
// from consuming the same change. Retain the revision on undo to reject late writes.
export const draftFile = '.next-permissions.json';
const record = z.strictObject({ id: z.uuid(), request: permissionSchema.optional() });
export type PermissionDraft = z.infer<typeof record>;

export async function readDraft(store: Store, task: string): Promise<PermissionDraft | undefined> {
  try {
    return record.parse(JSON.parse(await readFile(join(store.path(task), draftFile), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw Error(ui('无法核对下轮权限，请检查本地记录。', 'Cannot verify saved permissions. Check the local record.'));
  }
}

export function checkDraft(current?: PermissionDraft, expected?: string) {
  if (current?.id !== expected) throw Error(ui('下轮权限已变化，请刷新后核对。', 'Next-turn permissions changed. Refresh to review.'));
}

// Caller holds the task lock and has verified that this is still the live public tail.
export async function writeDraft(store: Store, task: string, expected?: string, request?: PermissionRequest) {
  checkDraft(await readDraft(store, task), expected);
  return { draft_id: await writePreference(join(store.path(task), draftFile), request) };
}

export async function writePreference(dest: string, request: object | undefined) {
  const id = randomUUID(), temp = dest + '.' + id;
  try {
    await writeFile(temp, JSON.stringify({ id, request }), { mode: 0o600, flag: 'wx' });
    await rename(temp, dest);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return id;
}

export async function consumeDraft(store: Store, task: string) {
  // The committed continuation link is authoritative even if cleanup fails.
  await unlink(join(store.path(task), draftFile)).catch(() => {});
}
