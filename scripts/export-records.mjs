import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settingsFromEnv } from '../dist/records.js';
import { Store } from '../dist/history.js';

const { stateDir: state, conversationsDir } = settingsFromEnv();
const store = new Store(state,conversationsDir);
const tasks = [];
let entries = [];
try { entries = await readdir(state, { withFileTypes: true }); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
for (const entry of entries) {
  if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
  try {
    const {createdAt,round} = JSON.parse(await readFile(join(state, entry.name, 'task.json'), 'utf8'));
    tasks.push({id:entry.name,createdAt,round});
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.round - b.round);
// Never replay a stale snapshot after a concurrent cleanup. Keep the launch lock short.
let turns = 0;
for (let i = 0; i < tasks.length; i += 8) {
  await store.locked(async () => {
    for (const {id} of tasks.slice(i,i+8)) {
      const task = await store.readIfPresent(id);
      if (!task) continue;
      await store.records.write(task);
      turns++;
    }
  });
}
console.log(JSON.stringify({ turns, index: join(store.records.dir, 'README.md') }));
