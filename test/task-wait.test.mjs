import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskChanges } from '../.test-dist/task-wait.js';

test('directory subscription observes repeated atomic task replacements without losing a pre-wait event', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'collab-watch-'));
  const changes = new TaskChanges(dir);
  try {
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      const waiting = changes.wait(5000);
      await writeFile(join(dir, 'new.json'), JSON.stringify({ round: i }));
      await rename(join(dir, 'new.json'), join(dir, 'task.json'));
      await waiting;
      assert.ok(performance.now() - started < 2000, 'Atomic replacement was not observed before the heartbeat.');
    }
  } finally { changes.close(); await rm(dir, { recursive: true, force: true }); }
});

test('watch failure falls back to heartbeat and abort removes pending listeners', async () => {
  const emitter = new EventEmitter(); let closes = 0;
  emitter.close = () => closes++;
  const changes = new TaskChanges('/unused', () => emitter);
  assert.equal(changes.watching,true);
  const pending = changes.wait(5000);
  emitter.emit('error', new Error('watch unavailable'));
  await pending;
  assert.equal(changes.watching,false);
  assert.equal(closes, 1);
  const controller = new AbortController();
  const cancelled = changes.wait(5000, controller.signal);
  controller.abort(new Error('stop waiting'));
  await assert.rejects(cancelled, /stop waiting/);
  await changes.wait(5);
  changes.close();
  const unavailable = new TaskChanges('/unused', () => { throw new Error('unsupported'); });
  try { await unavailable.wait(5); } finally { unavailable.close(); }
});

test('a queued update is retained until the consumer waits', async () => {
  const emitter = new EventEmitter(); emitter.close = () => {};
  let update;
  const changes = new TaskChanges('/unused', (_path, _options, callback) => { update = callback; return emitter; });
  update('rename', 'task.json');
  try { await changes.wait(5000); } finally { changes.close(); }
});
