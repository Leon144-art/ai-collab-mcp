import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../.test-dist/store.js';

test('readable records preserve full question and answer, update only at boundaries and deduplicate indexes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-records-'));
  const store = new Store(join(root, 'state'), join(root, 'readable'));
  const id = randomUUID();
  const task = { id, rootId: id, round: 1, provider: 'claude', model: 'fixture-model', createdAt: '2026-11-30T00:00:00Z',
    status: 'starting', prompt: 'Literal ``` text\n<private question>', context: 'explicit material' };
  let writes = 0;
  const original = store.records.write.bind(store.records);
  store.records.write = async value => { writes++; return original(value); };
  try {
    await store.write(task);
    await store.write(task);
    const pending = await readFile(store.records.path(task), 'utf8');
    assert.ok(pending.includes(task.prompt));
    assert.ok(pending.includes('explicit material'));
    for (let i = 0; i < 5; i++) {
      task.status = 'running'; task.result = `partial ${i}`;
      await store.write(task);
    }
    assert.equal(writes, 1);
    assert.equal(await readFile(store.records.path(task), 'utf8'), pending);
    task.status = 'completed'; task.result = 'complete answer\n' + 'x'.repeat(10000);
    await store.write(task);
    await store.write(task);
    assert.equal(writes, 2);
    const finished = await readFile(store.records.path(task), 'utf8');
    assert.ok(finished.includes(task.result));
    assert.equal((await stat(store.records.path(task))).mode & 0o777, 0o600);
    await original(task); // Backfill/restart is idempotent.
    const catalog = await readFile(join(root, 'readable', 'README.md'), 'utf8');
    const turns = await readFile(join(root, 'readable', id, 'README.md'), 'utf8');
    assert.equal(catalog.split(`](${id}/README.md)`).length - 1, 1);
    assert.equal(turns.split(`0001-${id}.md`).length - 1, 1);
    await assert.rejects(original({ ...task, rootId: '../../outside' }), /Invalid record identity/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('record export returns paths only and keeps the canonical task unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-record-export-'));
  const store = new Store(join(root, 'state'));
  const id = randomUUID();
  try {
    await store.write({ id, rootId: id, round: 1, provider: 'codex', status: 'completed', createdAt: '2026-11-30T00:00:00Z', prompt: 'PRIVATE_QUESTION', result: 'PRIVATE_ANSWER' });
    const before = await readFile(join(store.path(id), 'task.json'));
    const script = fileURLToPath(new URL('../scripts/export-records.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script], { env: { ...process.env, AI_COLLAB_STATE_DIR: store.dir, AI_COLLAB_CONVERSATIONS_DIR: join(root, 'visible') }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.turns, 1);
    assert.ok(!result.stdout.includes('PRIVATE_QUESTION'));
    assert.ok(!result.stdout.includes('PRIVATE_ANSWER'));
    assert.deepEqual(await readFile(join(store.path(id), 'task.json')), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
