import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Records, restoreMaterial } from '../dist/records.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const state = resolve(process.env.AI_COLLAB_STATE_DIR ?? join(root, '.state'));
const records = new Records(resolve(process.env.AI_COLLAB_CONVERSATIONS_DIR ?? (process.env.AI_COLLAB_STATE_DIR ? join(state, 'conversations') : join(root, 'conversations'))));
const tasks = [];
let entries = [];
try { entries = await readdir(state, { withFileTypes: true }); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
for (const entry of entries) {
  if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
  const dir = join(state, entry.name);
  let task;
  try { task = JSON.parse(await readFile(join(dir, 'task.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  tasks.push(await restoreMaterial(dir, task));
}
tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.round - b.round);
for (const task of tasks) await records.write(task);
console.log(JSON.stringify({ turns: tasks.length, index: join(records.dir, 'README.md') }));
