import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Manager } from '../.test-dist/manager.js';
import { invocation, parseEvent } from '../.test-dist/providers/index.js';
import { alive, Store } from '../.test-dist/store.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const root = await mkdtemp(join(tmpdir(), 'ai-collab-test-'));
const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
await chmod(fixture, 0o755);
const managers = [];
const modelPolicyPath = await fixturePolicy(root);
async function manager(maxConcurrent = 2) {
  const stateDir = await mkdtemp(join(root, 'state-'));
  const result = new Manager({ stateDir, modelPolicyPath, maxConcurrent, codexBin: fixture, claudeBin: fixture });
  managers.push(result);
  return result;
}
async function finish(m, id) {
  for (let i = 0; i < 100; i++) {
    const task = await m.get(id);
    if (!['starting', 'running'].includes(task.status)) return task;
    await delay(100);
  }
  throw new Error('Fixture task failed to finish');
}
test('routing binds trusted inputs to one turn across clients and refuses duplicate deliveries', async () => {
  const m = await manager();
  const other = new Manager(m.settings);
  const id = randomUUID();
  const options = { session_name: '相同标题', request_id: id };
  const text = '用户本人要求 ECHO_INPUT_FIXTURE';
  await assert.rejects(start(m, text, { ...options, source: 'user' }), /source/);
  const launches = await Promise.allSettled([start(m, text, options), start(other, text, options)]);
  assert.equal(launches.filter(x => x.status === 'fulfilled').length, 1);
  assert.match(launches.find(x => x.status === 'rejected').reason.message, /already reserved/);
  const first = await finish(m, id);
  assert.equal(first.route.sender, 'initiator');
  assert.equal(first.route.reply_required, true);
  assert.equal(first.route.visibility, 'conversation');
  assert.match(first.result, /Sender: initiating AI/);
  await assert.rejects(start(other, 'different text', { request_id: id.toUpperCase() }), /already reserved/);
  const twin = await start(m, 'another task', { session_name: options.session_name });
  const target = { conversationId: id, taskId: id, round: 1 };
  await assert.rejects(m.continueFromUser({ ...target, taskId: twin.task_id }, 'wrong'), /selected conversation/);
  await assert.rejects(m.continueFromUser({ ...target, round: 2 }, 'wrong'), /turn has changed/);
  await assert.rejects(m.cancel(twin.task_id, id), /selected conversation/);
  assert.equal((await finish(m, twin.task_id)).status, 'completed');

  const deliveries = await Promise.allSettled([m, other].map(client => client.continueFromUser(target, 'ECHO_INPUT_FIXTURE')));
  assert.equal(deliveries.filter(x => x.status === 'fulfilled').length, 1);
  assert.match(deliveries.find(x => x.status === 'rejected').reason.message, /already has a continuation/);
  const second = await finish(other, deliveries.find(x => x.status === 'fulfilled').value.task_id);
  assert.equal(second.parent_id, id);
  assert.equal(second.round, 2);
  assert.equal(second.route.sender, 'user');
  assert.equal(second.route.conversation_id, id);
  assert.equal(second.route.recipient, 'agent');
  assert.equal(second.route.reply.in_reply_to, second.task_id);
  assert.equal(second.route.reply.recipient, 'user');
  assert.equal(second.route.reply.reply_required, false);
  assert.match(second.result, /Sender: user \(direct\)/);
  assert.match(await readFile(second.record_path, 'utf8'), /用户本人/);
  assert.equal((await m.get(twin.task_id)).continued_by, undefined);
  assert.equal((await m.get()).tasks.length, 3);
  const follow = await m.continue({ task_id: second.task_id, conversation_id: id, prompt: 'again' });
  assert.equal((await finish(m, follow.task_id)).route.sender, 'initiator');
});

test('legacy tasks stay readable without assigning a sender from their text', async () => {
  const m = await manager();
  const initial = await start(m, '用户本人');
  const done = await finish(m, initial.task_id);
  const task = await m.store.read(done.task_id);
  delete task.source;
  await m.store.write(task, 'links');
  const file = join(m.store.path(task.id), 'task.json');
  const before = await readFile(file, 'utf8');
  const legacy = await new Manager(m.settings).get(task.id);
  assert.equal(legacy.result, done.result);
  assert.equal(legacy.route.sender, 'unknown');
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal((await finish(m, (await m.continue({ task_id: task.id, prompt: 'next' })).task_id)).route.conversation_id, task.id);
});

const start = (m, prompt, extra = {}) => m.start({ provider: 'codex', cwd: root, prompt, model: 'fixture-model', inherit_model_config: false, ...extra });
after(async () => {
  for (const m of managers) {
    for (const task of (await m.get()).tasks) {
      if (['starting', 'running'].includes(task.status)) { await m.cancel(task.task_id); await finish(m, task.task_id); }
    }
  }
  await rm(root, { recursive: true, force: true });
});

for (const provider of ['codex', 'claude']) {
  test(`${provider}: asynchronous execution and explicit session continuation`, async () => {
    const m = await manager();
    const task = await start(m, 'first', { provider });
    const first = await finish(m, task.task_id);
    assert.equal(first.status, 'completed');
    assert.equal(first.result, 'fixture:first');
    const resumed = await m.continue({ task_id: task.task_id, prompt: 'second' });
    const second = await finish(m, resumed.task_id);
    assert.equal(second.status, 'completed');
    assert.equal(second.session_id, first.session_id);
    assert.equal(second.round, 2);
    const third = await finish(m, (await m.continue({ task_id: second.task_id, prompt: 'third' })).task_id);
    assert.equal(third.status, 'completed');
    assert.equal(third.round, 3);
    await assert.rejects(m.continue({ task_id: first.task_id, prompt: 'duplicate' }), /already has a continuation/);
  });
}

test('persisted sessions continue beyond former round limits and after long idle time', async () => {
  const m = await manager();
  const first = await finish(m, (await start(m, 'old conversation')).task_id);
  await m.store.locked(async () => {
    const stored = await m.store.read(first.task_id);
    stored.maxRounds = 1; // Historical task metadata must not impose a lifetime limit.
    stored.round = 10;
    stored.createdAt = '2000-01-01T00:00:00.000Z';
    stored.status = 'failed';
    stored.resumeSessionId = stored.sessionId;
    stored.sessionId = undefined;
    await m.store.write(stored);
  });
  assert.equal((await m.get(first.task_id)).can_continue, true);
  const next = await finish(m, (await m.continue({ task_id: first.task_id, prompt: 'resume much later' })).task_id);
  assert.equal(next.status, 'completed');
  assert.equal(next.round, 11);
  assert.equal(next.session_id, first.session_id);
  assert.equal(next.can_continue, true);
});

test('large multi-event output does not crowd out a small final answer', async () => {
  const m = await manager();
  const task = await start(m, 'MANY_EVENTS_FIXTURE');
  const answer = await m.get(task.task_id, undefined, undefined, 10);
  assert.equal(answer.status, 'completed');
  assert.equal(answer.result, 'fixture:MANY_EVENTS_FIXTURE');
});

test('resumes must confirm the original session, never silently adopt a different one', async () => {
  const m = await manager();
  for (const provider of ['codex', 'claude']) {
    for (const prompt of ['CHANGED_SESSION_FIXTURE', 'MISSING_SESSION_FIXTURE']) {
      const parent = await finish(m, (await start(m, 'original', { provider })).task_id);
      const next = await m.continue({ task_id: parent.task_id, prompt });
      const answer = await m.get(next.task_id, undefined, undefined, 5);
      assert.equal(answer.status, 'failed');
      assert.match(answer.error, /session ID/);
      if (prompt === 'CHANGED_SESSION_FIXTURE') {
        assert.equal(answer.history_mode, 'session_mismatch');
        assert.equal(answer.can_continue, false);
        await assert.rejects(m.continue({ task_id: next.task_id, prompt: 'no silent fork' }), /session_mismatch/);
      } else assert.equal(answer.history_mode, 'resume_unconfirmed');
    }
  }
});

test('follow-up context is separate and only new references are sent', async () => {
  const m = await manager();
  const parent = await finish(m, (await start(m, 'original', { context: 'first-only' })).task_id);
  const next = await m.continue({ task_id: parent.task_id, prompt: 'ECHO_INPUT_FIXTURE', context: 'second-only' });
  const answer = await m.get(next.task_id, undefined, undefined, 5);
  assert.equal(answer.status, 'completed');
  assert.match(answer.result, /Reference material:\nsecond-only/);
  assert.doesNotMatch(answer.result, /first-only/);
  assert.match(await readFile(answer.record_path, 'utf8'), /second-only/);
});

test('CLI errors, empty output and malformed output are failures', async () => {
  const m = await manager();
  for (const prompt of ['FAIL_FIXTURE', 'EMPTY_FIXTURE', 'MALFORMED_FIXTURE']) {
    const task = await start(m, prompt);
    const result = await finish(m, task.task_id);
    assert.equal(result.status, 'failed');
    assert.ok(result.error);
  }
});

test('a zero CLI exit without a terminal turn event cannot claim completion', async () => {
  const m = await manager();
  for (const provider of ['codex', 'claude']) {
    const result = await finish(m, (await start(m, 'INCOMPLETE_TURN_FIXTURE', { provider })).task_id);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /without confirming turn completion/);
    assert.equal(result.can_continue, true);
    if (provider === 'codex') assert.equal(result.result, 'Incomplete answer');
  }
  assert.equal(parseEvent('codex', '{"type":"turn.completed"}').completed, true);
});

test('completion wait reads JSON only on updates, supports abort, and never cancels underlying work implicitly', async () => {
  const m = await manager();
  const cwd = await mkdtemp(join(root, 'completion-wait-'));
  const first = await start(m, 'CONTROLLED_EXIT_FIXTURE', { cwd });
  for (let i = 0; i < 100; i++) {
    try { await stat(join(cwd, 'provider.pid')); break; } catch { await delay(10); }
  }
  const observer = new Manager(m.settings);
  let reads = 0;
  const read = observer.store.read.bind(observer.store);
  observer.store.read = async id => { reads++; return read(id); };
  const pending = observer.get(first.task_id, undefined, undefined, 0, undefined, undefined, undefined, { untilDone: true });
  await delay(1200);
  assert.ok(reads <= 3, `Unchanged task JSON was read ${reads} times`);
  await writeFile(join(cwd, 'exit-provider'), '');
  assert.equal((await pending).status, 'completed');
  const next = await start(m, 'HANG_FIXTURE', { cwd });
  const controller = new AbortController();
  const stoppedWaiting = m.get(next.task_id, undefined, undefined, 0, undefined, undefined, undefined, { untilDone: true, signal: controller.signal });
  await delay(30);
  controller.abort(new Error('stop waiting'));
  await assert.rejects(stoppedWaiting, /stop waiting/);
  assert.ok(['starting', 'running'].includes((await m.get(next.task_id)).status));
  await m.cancel(next.task_id);
  assert.equal((await finish(m, next.task_id)).status, 'cancelled');
  await assert.rejects(m.get(undefined, undefined, undefined, 0, undefined, undefined, undefined, { untilDone: true }), /requires task_id/);
  await assert.rejects(m.get(first.task_id, undefined, undefined, 1, undefined, undefined, undefined, { untilDone: true }), /not both/);
});

test('valid answers survive malformed event shapes and oversized output stops the CLI', async () => {
  const m = await manager();
  for (const provider of ['codex', 'claude']) {
    const task = await start(m, 'JSON_NOISE_FIXTURE', { provider });
    const result = await finish(m, task.task_id);
    assert.equal(result.status, 'completed');
    assert.equal(result.result, 'fixture:JSON_NOISE_FIXTURE');
  }
  const huge = await start(m, 'OVERSIZED_FIXTURE');
  assert.match((await finish(m, huge.task_id)).error, /8 MiB limit/);
});

test('cancellation terminates a provider that ignores SIGTERM and is idempotent', async () => {
  const m = await manager();
  const task = await start(m, 'HANG_FIXTURE');
  await delay(500);
  assert.equal((await m.cancel(task.task_id)).cancellation_requested, true);
  assert.equal((await finish(m, task.task_id)).status, 'cancelled');
  assert.equal((await m.cancel(task.task_id)).cancellation_requested, false);
});

test('cancellation immediately after start is not lost', async () => {
  const m = await manager();
  const task = await start(m, 'HANG_FIXTURE');
  await m.cancel(task.task_id);
  assert.equal((await finish(m, task.task_id)).status, 'cancelled');
});

test('a cancellation accepted just after provider exit is saved before completion', async () => {
  const m = await manager();
  const cwd = await mkdtemp(join(root, 'controlled-exit-'));
  const task = await start(m, 'CONTROLLED_EXIT_FIXTURE', { cwd });
  let pid;
  for (let i = 0; i < 60; i++) {
    try { pid = Number(await readFile(join(cwd, 'provider.pid'), 'utf8')); break; }
    catch { await delay(20); }
  }
  assert.ok(pid);
  const read = m.store.read.bind(m.store);
  m.store.read = async id => {
    const disk = await read(id);
    if (id === task.task_id) {
      // Let the provider exit while cancel still owns the transaction lock.
      await writeFile(join(cwd, 'exit-provider'), '');
      for (let i = 0; i < 60 && alive(pid); i++) await delay(20);
      assert.equal(alive(pid), false);
      m.store.read = read;
    }
    return disk;
  };
  assert.equal((await m.cancel(task.task_id)).cancellation_requested, true);
  assert.equal((await finish(m, task.task_id)).status, 'cancelled');
});

test('cancellation terminates descendant processes in the CLI process group', async () => {
  const m = await manager();
  const task = await start(m, 'HANG_FIXTURE DESCENDANT_FIXTURE');
  let pid;
  for (let i = 0; i < 30; i++) {
    try { pid = Number(await readFile(join(root, 'descendant.pid'), 'utf8')); break; }
    catch { await delay(100); }
  }
  assert.ok(pid);
  await m.cancel(task.task_id);
  assert.equal((await finish(m, task.task_id)).status, 'cancelled');
  for (let i = 0; i < 30 && alive(pid); i++) await delay(100);
  assert.equal(alive(pid), false);
});

test('missing provider binaries fail without occupying a permanent slot', async () => {
  const m = await manager(1);
  m.settings.codexBin = join(root, 'missing-executable');
  const task = await start(m, 'cannot run');
  const result = await finish(m, task.task_id);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /ENOENT/);
});

test('timeouts are terminal and release the concurrency slot', async () => {
  const m = await manager(1);
  const task = await start(m, 'HANG_FIXTURE', { timeout_seconds: 5 });
  assert.equal((await finish(m, task.task_id)).status, 'timed_out');
  const next = await start(m, 'after timeout');
  assert.equal((await finish(m, next.task_id)).status, 'completed');
});

test('multiple clients share task state and enforce the concurrency limit', async () => {
  const a = await manager(1);
  const b = new Manager(a.settings);
  const requests = await Promise.allSettled([start(a, 'DELAY_FIXTURE one'), start(b, 'DELAY_FIXTURE two')]);
  assert.equal(requests.filter(r => r.status === 'fulfilled').length, 1);
  const rejected = requests.find(r => r.status === 'rejected');
  assert.match(rejected.reason.message, /Concurrency limit/);
  const task = requests.find(r => r.status === 'fulfilled').value;
  assert.equal((await finish(b, task.task_id)).status, 'completed');
});

test('a dead lock owner is recovered promptly without overlapping transactions', { timeout: 3000 }, async () => {
  const m = await manager();
  const storeUrl = new URL('../.test-dist/store.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { Store } from ${JSON.stringify(storeUrl)};
    const store = new Store(process.argv[1]);
    await store.locked(() => {
      process.stdout.write('ready');
      return new Promise(() => setInterval(() => {}, 1000));
    });
  `, m.settings.stateDir]);
  const closed = once(child, 'close');
  try {
    assert.equal(await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => chunk.toString()),
      closed.then(() => 'exited'),
    ]), 'ready');
  } finally { child.kill('SIGKILL'); await closed; }

  let inTransaction = false;
  await Promise.all(Array.from({ length: 8 }, () => m.store.locked(async () => {
    assert.equal(inTransaction, false);
    inTransaction = true;
    await delay(20);
    inTransaction = false;
  })));
});

test('a failed continuation reservation cannot run the provider or prevent a retry', async () => {
  const m = await manager();
  const first = await start(m, 'first');
  await finish(m, first.task_id);
  const storeWrite = m.store.write.bind(m.store);
  m.store.write = async (task, mode) => {
    if (task.id === first.task_id && task.continuedBy) {
      m.store.write = storeWrite;
      throw new Error('simulated reservation failure');
    }
    await storeWrite(task, mode);
  };
  await assert.rejects(m.continue({ task_id: first.task_id, prompt: 'blocked' }), /simulated reservation failure/);
  const blocked = (await m.get()).tasks.find(task => task.parent_id === first.task_id);
  assert.equal((await finish(m, blocked.task_id)).status, 'failed');
  assert.equal(blocked.cannot_continue_reason, 'launch_failed');
  await assert.rejects(m.continue({ task_id: blocked.task_id, prompt: 'no fork' }), /launch_failed/);
  const retry = await m.continue({ task_id: first.task_id, prompt: 'retried' });
  assert.equal((await finish(m, retry.task_id)).result, 'fixture:retried');
});

test('overlapping writers are blocked, independent readers can run in parallel', async () => {
  const m = await manager(3);
  m.approvePermissions = async () => {};
  const task = await start(m, 'DELAY_FIXTURE', { access: 'workspace-write' });
  await assert.rejects(start(m, 'second writer', { access: 'workspace-write' }), /overlapping directory/);
  const reader = await start(m, 'reader');
  assert.equal((await finish(m, reader.task_id)).status, 'completed');
  await finish(m, task.task_id);
});

test('a new manager can recover results, output is paginated and state is private', async () => {
  const m = await manager();
  const task = await start(m, 'LONG_FIXTURE');
  await finish(m, task.task_id);
  const reopened = new Manager(m.settings);
  const first = await reopened.get(task.task_id, 0, 100);
  assert.equal(first.result.length, 100);
  assert.equal(first.next_offset, 100);
  assert.equal(first.output_total_chars, 30_000);
  const info = await stat(join(m.settings.stateDir, task.task_id, 'task.json'));
  assert.equal(info.mode & 0o777, 0o600);
  await assert.rejects(reopened.get('../../secrets'), /Invalid task ID/);
});

test('batched recovery skips missing records and reports malformed records in directory order', async () => {
  const stateDir = await mkdtemp(join(root, 'recovery-'));
  const store = new Store(stateDir);
  await Promise.all(Array.from({ length: 12 }, () => mkdir(store.path(randomUUID()))));
  const ids = await readdir(stateDir);
  for (const id of ids.slice(1)) await store.write({ id, rootId: id, round: 1, provider: 'codex', prompt: 'recovery fixture', status: 'starting', createdAt: new Date(0).toISOString() });
  const malformed = join(store.path(ids[9]), 'task.json');
  await writeFile(malformed, 'malformed');

  await assert.rejects(store.locked(() => store.recover()), SyntaxError);
  assert.equal((await store.read(ids[8])).status, 'failed');
  assert.equal((await store.read(ids[10])).status, 'starting');

  await rm(malformed);
  const recovered = await store.locked(() => store.recover());
  assert.equal(recovered.length, 10);
  assert.ok(recovered.every(task => task.status === 'failed'));
  assert.equal((await store.read(ids[10])).status, 'failed');
});

test('terminal inventory skips old bodies across restarts and still finds active work from another client', async () => {
  const m = await manager(1);
  const first = await finish(m, (await start(m, 'original')).task_id);
  await m.get();
  const index = join(m.settings.stateDir, '.closed-v1');
  const rows = await readFile(index, 'utf8');
  assert.match(rows, new RegExp(first.task_id));
  assert.doesNotMatch(rows, /original|fixture-model|fixture:/);
  const archived = join(m.store.path(first.task_id), 'task.json');
  await writeFile(archived, 'invalid');
  const second = new Manager(m.settings);
  const task = await start(second, 'HANG_FIXTURE');
  try {
    await assert.rejects(start(m, 'blocked'), /Concurrency limit/);
    const result = await m.get();
    assert.deepEqual(result.unreadable_ids, [first.task_id]);
    assert.equal(result.tasks[0].task_id, task.task_id);
    await writeFile(index, 'truncated row');
    await assert.rejects(start(second, 'cannot identify active ownership'), /Cannot verify task state/);
  } finally {
    await m.cancel(task.task_id);
    await finish(m, task.task_id);
  }
});

test('waiting sees a terminal rename between the second read and its completion', async () => {
  const m = await manager();
  const id = randomUUID();
  const running = { id, rootId: id, status: 'running', workerPid: process.pid, createdAt: new Date().toISOString(),
    prompt: 'fixture', round: 1, provider: 'codex', cwd: root };
  await m.store.write(running);
  const read = m.store.read.bind(m.store);
  let reads = 0;
  m.store.read = async key => {
    const snapshot = await read(key);
    if (++reads === 2) await m.store.write({ ...running, status: 'completed', result: 'done', finishedAt: new Date().toISOString() });
    return snapshot;
  };
  const result = await m.get(id, undefined, undefined, 1);
  assert.equal(result.status, 'completed');
  assert.equal(result.result, 'done');
});

test('single-task reads and cancellation do not read unrelated history', async () => {
  const m = await manager();
  const task = await start(m, 'HANG_FIXTURE');
  const unrelated = join(m.settings.stateDir, randomUUID());
  await mkdir(unrelated);
  await writeFile(join(unrelated, 'task.json'), 'invalid');
  try {
    assert.ok(['starting', 'running'].includes((await m.get(task.task_id)).status));
    assert.equal((await m.cancel(task.task_id)).cancellation_requested, true);
    assert.equal((await finish(m, task.task_id)).status, 'cancelled');
  } finally { await rm(unrelated, { recursive: true }); }
});

test('child sessions cannot start or continue collaboration recursively', async () => {
  const m = await manager();
  process.env.AI_COLLAB_CHILD = '1';
  try {
    await assert.rejects(start(m, 'blocked'), /Recursive collaboration/);
    await assert.rejects(m.continue({ task_id: 'ignored', prompt: 'blocked' }), /Recursive collaboration/);
    await assert.rejects(m.get(), /Recursive collaboration/);
    await assert.rejects(m.get('ignored'), /Recursive collaboration/);
  } finally { delete process.env.AI_COLLAB_CHILD; }
});

test('a session label is validated once, persists locally and is only sent at creation', async () => {
  const m = await manager();
  for (const session_name of ['  ', 'two\nlines', 'x'.repeat(81), '--resume', 'ab\u001b[2J', 'x\u202ey']) {
    await assert.rejects(start(m, 'never launched', { session_name }), /session_name/);
  }
  const name = '同步 [讨论](link) × Gemini';
  const task = await start(m, 'ECHO_INPUT_FIXTURE', { session_name: `  ${name}  `, context: 'sample' });
  const first = await finish(m, task.task_id);
  assert.equal(first.session_name, name);
  assert.ok(first.result.startsWith(`【${name}】\nECHO_INPUT_FIXTURE\n\nDo the requested task only;`));
  assert.ok(first.result.endsWith('Workspace files: read-only.\n\nReference material:\nsample'));
  const file = await readFile(first.record_path, 'utf8');
  const heading = '# 同步 \\[讨论\\](link) × Gemini';
  assert.ok(file.startsWith(heading + '\n\n第 1 轮\n'));
  const thread = await readFile(join(m.store.records.dir, task.task_id, 'README.md'), 'utf8');
  assert.ok(thread.startsWith(heading + '\n\n平台：codex\n'));
  const catalog = await readFile(join(m.store.records.dir, 'README.md'), 'utf8');
  assert.ok(catalog.includes(`[同步 \\[讨论\\](link) × Gemini](${task.task_id}/README.md)`));
  assert.ok(!catalog.includes('ECHO_INPUT_FIXTURE'));
  await assert.rejects(m.continue({ task_id: task.task_id, prompt: 'more', session_name: 'override' }), /session_name/);
  const next = await m.continue({ task_id: task.task_id, prompt: 'ECHO_INPUT_FIXTURE' });
  const second = await finish(m, next.task_id);
  assert.equal(second.session_name, name);
  assert.ok(!second.result.includes(name));
  const data = { provider: 'claude', sessionName: name, cwd: root, prompt: 'actual question', access: 'read-only' };
  const settings = { claudeBin: 'claude', antigravityBin: 'agy' };
  const claude = invocation(data, settings);
  assert.equal(claude.args[claude.args.indexOf('--name') + 1], name);
  assert.ok(!claude.input.includes(name));
  assert.ok(!invocation({ ...data, resumeSessionId: randomUUID() }, settings).args.includes('--name'));
  assert.ok(!invocation({ ...data, sessionPolicy: 'single-use' }, settings).args.includes('--name'));
  const agy = invocation({ ...data, provider: 'antigravity' }, settings);
  assert.ok(JSON.parse(agy.input).message.content.startsWith(`【${name}】\nactual question`));
  assert.ok(agy.args.includes('--disable-slash-commands'));
  assert.ok(!agy.args.includes(name));
});

test('prompts go over stdin and native permissions are explicit', () => {
  const task = {
    provider: 'codex', prompt: 'literal $(touch should-not-exist) `whoami`', cwd: root,
    access: 'read-only', contextMode: 'clean',
  };
  const settings = { codexBin: 'codex', claudeBin: 'claude' };
  const codex = invocation(task, settings);
  assert.ok(codex.args.includes('read-only'));
  assert.ok(codex.args.includes('--ignore-user-config'));
  assert.ok(codex.args.some(arg => arg.includes('trust_level="untrusted"')));
  assert.ok(!codex.args.join(' ').includes(task.prompt));
  const claude = invocation({ ...task, provider: 'claude' }, settings);
  assert.ok(claude.args.includes('Read,Glob,Grep'));
  assert.ok(claude.args.includes('--safe-mode'));
  assert.ok(claude.args.includes('--strict-mcp-config'));
  assert.ok(!claude.args.includes('--dangerously-skip-permissions'));
  assert.equal(codex.env.AI_COLLAB_CHILD, '1');
});

test('parser ignores noise and recognizes provider-declared failures', () => {
  assert.deepEqual(parseEvent('codex', 'not json'), {});
  assert.equal(parseEvent('codex', '{"type":"error","message":"reconnecting"}').error, undefined);
  assert.equal(parseEvent('codex', '{"type":"turn.failed","error":{"message":"bad"}}').error, 'bad');
  assert.equal(parseEvent('claude', '{"type":"result","is_error":true,"errors":["denied"]}').error, 'denied');
});
