import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile, appendFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { assertNativeView, platformDescription } from '../.test-dist/platforms.js';
import { invocation } from '../.test-dist/providers/index.js';
import { AgyTurn, transcriptPath } from '../.test-dist/providers/agy-turn.js';
import { nativeInvocation } from '../.test-dist/native-view.js';
import { Manager } from '../.test-dist/manager.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const provider = 'antigravity';
const task = { provider, prompt: '仅本轮可见', cwd: '/tmp', model: 'fixture-model', access: 'read-only', contextMode: 'clean' };
const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
const flag = (run, option) => run.args[run.args.indexOf(option) + 1];

test('native view is opt-in, platform scoped, and preserves the headless permissions and message', () => {
  assertNativeView(provider, 'darwin');
  assert.throws(() => assertNativeView(provider, 'linux'), /not integrated/);
  for (const id of ['codex', 'claude']) {
    assert.equal(platformDescription(id).native_view, undefined);
    assert.throws(() => nativeInvocation({ ...task, provider: id }, {}), /not integrated/);
  }
  for (const capabilities of [[], ['web_fetch'], ['shell']]) {
    const input = { ...task, capabilities, resumeSessionId: 'same-id', effort: 'low' };
    const headless = invocation(input, { antigravityBin: fixture });
    const visible = invocation({ ...input, nativeView: true }, { antigravityBin: fixture });
    const settings = JSON.parse(flag(visible, '--settings'));
    const { agentViewOnStart, statusLine, ...same } = settings;
    assert.equal(agentViewOnStart, false);
    assert.ok(statusLine.command.includes('AI_COLLAB_STATUS_SOCKET'));
    assert.deepEqual(same, JSON.parse(flag(headless, '--settings')));
    assert.equal(visible.input, JSON.parse(headless.input).message.content);
    assert.equal(visible.toolsRecorded, false);
    assert.equal(visible.args.includes('--input-format'), false);
    assert.equal(visible.args.includes('--sandbox'), headless.args.includes('--sandbox'));
    for (const key of ['--model', '--effort', '--conversation']) assert.equal(flag(visible, key), flag(headless, key));
    assert.ok(!visible.args.join(' ').includes(task.prompt));
  }
});

test('resume reads only new public records and rejects mismatches, partial answers and duplicate prompts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'native-turn-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.throws(() => transcriptPath(root, '../../other'), /Invalid/);
  const p = join(root, 'turn');
  const row = obj => JSON.stringify({ status: 'DONE', ...obj }) + '\n';
  const user = row({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\n问题\n</USER_REQUEST>\nmetadata' });
  const answer = { source: 'MODEL', type: 'PLANNER_RESPONSE', model: task.model, content: '答案', thinking: 'not for export' };
  const old = '历史不应被读取\n';
  await writeFile(p, old + user + row({ ...answer, tool_calls: [{}] }) + row({ ...answer, status: 'ACTIVE' }));
  const turn = new AgyTurn('问题', Buffer.byteLength(old));
  assert.equal(await turn.read(p), undefined);
  await appendFile(p, row(answer).trimEnd());
  assert.equal(await turn.read(p), undefined);
  await appendFile(p, '\n');
  assert.deepEqual(await turn.read(p), { model: task.model, response: '答案' });
  await assert.rejects(new AgyTurn('另一轮', Buffer.byteLength(old)).read(p), /did not match/);
  await appendFile(p, user);
  await assert.rejects(turn.read(p), /did not match/);
});

test('real PTY with local fakes: one display, resume, close, cancellation, policy and fallback boundaries', {
  skip: process.platform !== 'darwin', timeout: 30000,
}, async t => {
  const root = await realpath(await mkdtemp('/tmp/aic-test-'));
  const old = process.env.AGY_CONFIG_DIR;
  process.env.AGY_CONFIG_DIR = join(root, 'provider');
  const stateDir = join(root, 'state');
  const modelPolicyPath = await fixturePolicy(root);
  await chmod(fixture, 0o755);
  const viewDefaultsPath = join(root, 'view-defaults.json');
  await writeFile(viewDefaultsPath, JSON.stringify({ providers: { antigravity: 'native' } }));
  const m = new Manager({ stateDir, antigravityBin: fixture, modelPolicyPath, viewDefaultsPath, maxConcurrent: 2 });
  const servers = [], frames = [];
  // Supply an already connected display endpoint before the worker starts.
  // The test never needs Terminal.app or a real provider.
  const write = m.store.write.bind(m.store);
  let accepted, closeDisplay = false;
  m.store.write = async (entry, mode) => {
    // The first write claims the directory exclusively, before the worker starts.
    await write(entry, mode);
    if (mode === 'create' && entry.nativeView && !entry.parentId) {
      const path = m.store.path(entry.id);
      const server = createServer(socket => {
        frames.push('');
        const index = frames.length - 1;
        socket.on('data', chunk => {
          frames[index] += chunk;
          const match = frames[index].match(/accepted=(\d+)/);
          if (match && closeDisplay) socket.destroy();
          if (match && accepted) { accepted(Number(match[1])); accepted = undefined; }
        });
      });
      servers.push(server);
      await new Promise((resolve, reject) => server.listen(join(path, 'view.sock'), resolve).on('error', reject));
    }
  };
  t.after(async () => {
    for (const server of servers) server.close();
    if (old === undefined) delete process.env.AGY_CONFIG_DIR;
    else process.env.AGY_CONFIG_DIR = old;
    await rm(root, { recursive: true, force: true });
  });
  const start = prompt => m.start({ provider, cwd: root, prompt, model: task.model, inherit_model_config: false, timeout_seconds: 8 }, 'native');
  const wait = entry => m.get(entry.task_id, undefined, undefined, 0, true, undefined, undefined, { untilDone: true });
  const first = await wait(await m.start({ provider, cwd: root, prompt: '第一轮', model: task.model, inherit_model_config: false, timeout_seconds: 8 }));
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.result, '答复 第一轮');
  assert.equal(first.view, 'native');
  await writeFile(viewDefaultsPath, JSON.stringify({ providers: { antigravity: true } }));
  const second = await wait(await m.continue({ task_id: first.task_id, prompt: '第二轮' }));
  assert.equal(second.result, '答复 第二轮', second.error);
  assert.equal(second.session_id, first.session_id);
  assert.equal(servers.length, 1);
  assert.equal(frames.length, 2);
  assert.ok(frames[1].includes(second.result));
  assert.doesNotMatch(await readFile(join(m.store.path(second.task_id), 'task.json'), 'utf8'), /not for export|private@example/);
  const ordinary = await wait(await m.continue({ task_id: second.task_id, prompt: 'background' }, false));
  assert.equal(ordinary.result, 'fixture:background');
  assert.equal(ordinary.view, undefined);
  assert.equal(frames.length, 2);
  await writeFile(viewDefaultsPath, JSON.stringify({ providers: { antigravity: 'inline' } }));
  closeDisplay = true;
  const detached = await wait(await start('close display'));
  assert.equal(detached.result, '答复 close display', detached.error);
  closeDisplay = false;
  await writeFile(join(root, 'needs-trust'), 'must not auto-trust a populated folder');
  const untrusted = await wait(await start('nonempty workspace'));
  assert.match(untrusted.error, /requires trust/);
  await rm(join(root, 'needs-trust'));
  assert.match((await wait(await start('APPROVE'))).error, /requested approval/);
  const unsafe = await wait(await start('bad\x1b[201~'));
  assert.equal(unsafe.status, 'failed');
  assert.match(unsafe.error, /control keys/);
  for (const reason of ['cancel', 'policy']) {
    const ready = new Promise(resolve => { accepted = resolve; });
    const entry = await start('HOLD');
    const pid = await ready;
    if (reason === 'cancel') await m.cancel(entry.task_id);
    else await writeFile(modelPolicyPath, JSON.stringify({ version: 1, enabled: false, models: {} }));
    const stopped = await wait(entry);
    assert.equal(stopped.status, reason === 'cancel' ? 'cancelled' : 'failed', stopped.error);
    if (reason === 'policy') assert.match(stopped.error, /disabled/);
    await delay(100);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
  await assert.rejects(start('disabled'), /disabled/);
  await assert.rejects(m.continue({ task_id: ordinary.task_id, prompt: 'disabled' }, 'native'), /disabled/);
});
