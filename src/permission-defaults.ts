import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ui } from './locale.js';
import type { limitsFor } from './model-policy.js';
import { writePreference } from './permission-draft.js';
import { platformDescription } from './platforms.js';
import type { Store } from './store.js';
import { hasBaselineShell, type TaskCapability } from './task-capabilities.js';
import type { Provider } from './types.js';

// Preferences are requests, never approvals. Paths, write access, review mode
// and domain lists stay out of this file and out of the app's defaults API.
export const defaultsSchema = z.strictObject({
  web_search:z.boolean().optional(), web_fetch:z.boolean().optional(), shell:z.boolean().optional(),
  permission_scope:z.enum(['turn','session']).optional(),
});
export type Defaults = z.infer<typeof defaultsSchema>;
const entry = z.strictObject({ id:z.uuid(), request:defaultsSchema });
type Limits = ReturnType<typeof limitsFor>;

function path(store: Store, provider: Provider, model: string) {
  const key = createHash('sha256').update(model).digest('hex');
  return join(store.dir, '.model-defaults-v1', provider + '-' + key + '.json');
}

function adjustable(provider: Provider, limits: Limits) {
  return platformDescription(provider).optional_task_capabilities.filter(id =>
    id === 'shell' ? !hasBaselineShell(provider) && limits?.shell !== false : limits?.web_tools !== false);
}

export async function readDefaults(store: Store, provider: Provider, model?: string) {
  if (!model || !platformDescription(provider).optional_task_capabilities.length) return;
  try {
    return entry.parse(JSON.parse(await readFile(path(store,provider,model),'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw Error(ui('无法读取该模型的权限偏好。','Cannot read model permission preferences.'));
  }
}

export function defaultTools(provider: Provider, values: Defaults, limits: Limits) {
  return adjustable(provider, limits).filter(id => values[id] ?? id !== 'shell');
}

export async function cardDefaults(store: Store, provider: Provider, model: string, limits: Limits) {
  const saved = await readDefaults(store,provider,model);
  return { model, id:saved?.id, available:adjustable(provider,limits),
    tools:defaultTools(provider,saved?.request ?? {},limits), scope:saved?.request.permission_scope ?? 'turn' };
}

// Both the live card and history settings check their binding and current
// model policy, then write under the same lock with the displayed revision.
export async function saveDefaults(store: Store, provider: Provider, model: string, limits: Limits,
  expected: string | undefined, changes: Defaults) {
  const saved = await readDefaults(store,provider,model);
  if (saved?.id !== expected) throw Error(ui('模型偏好已变化，请重新加载设置。','Model defaults changed. Reload settings.'));
  const allowed = adjustable(provider,limits);
  if (Object.keys(changes).some(key=>key!=='permission_scope' && !allowed.includes(key as TaskCapability)))
    throw Error(ui('该模型不支持此设置或已被权限策略限制。','Unsupported setting or blocked by policy.'));
  const file = path(store,provider,model);
  await mkdir(dirname(file),{recursive:true,mode:0o700});
  const values = {...saved?.request,...changes};
  const id = await writePreference(file,values);
  return { id, tools:defaultTools(provider,values,limits), scope:values.permission_scope ?? 'turn' };
}
