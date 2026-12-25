import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Records, restoreMaterial, settingsFromEnv } from '../dist/records.js';

const { stateDir: state, conversationsDir } = settingsFromEnv();
const records = new Records(conversationsDir);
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
