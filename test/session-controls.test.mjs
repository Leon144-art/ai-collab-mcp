import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Manager } from '../.test-dist/manager.js';
import { createDriver } from '../.test-dist/providers/session-claude.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
async function finish(manager, task) {
  for (let i = 0; i < 15; i++) {
    const result = await manager.get(task.task_id, 0, 60000, 1);
    if (!['starting', 'running'].includes(result.status)) return result;
  }
  throw new Error('Control fixture did not finish');
}
async function setup(provider, run) {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-control-'));
  const policy = await fixturePolicy(root);
  const manager = new Manager({ stateDir: join(root, 'state'), modelPolicyPath: policy, maxConcurrent: 2, codexBin: fixture, claudeBin: fixture });
  manager.approvePermissions = async () => {};
  try {
    const first = await finish(manager, await manager.start({ provider, cwd: root, prompt: 'first turn', model: 'fixture-model', inherit_model_config: false, context_mode: provider === 'codex' ? 'native' : 'clean' }));
    await run(manager, first, root, policy);
  } finally {
    for (const task of (await manager.get()).tasks) if (['starting', 'running'].includes(task.status)) {
      await manager.cancel(task.task_id); await finish(manager, task);
    }
    await rm(root, { recursive: true, force: true });
  }
}

for (const provider of ['codex', 'claude']) test(`${provider}: native compact confirmation preserves session and allows normal follow-up`, async () => {
  await setup(provider, async (manager, first, root) => {
    const controlled = await manager.control({ task_id: first.task_id, operation: 'compact', options: provider === 'claude' ? { focus: 'keep decisions' } : {} });
    const result = await finish(manager, controlled);
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.operation, 'compact');
    assert.equal(result.route.sender, 'system');
    assert.equal(result.route.reply_required, false);
    assert.equal(result.route.reply, undefined);
    assert.equal(result.compaction.trigger, 'manual');
    assert.equal(result.result, 'Native session compaction completed.');
    assert.equal(result.session_id, first.session_id);
    const after = await finish(manager, await manager.continue({ task_id: result.task_id, prompt: 'after compaction' }));
    assert.equal(after.result, 'fixture:after compaction');
    assert.equal(after.session_id, first.session_id);
    assert.equal(after.operation, undefined);
    if (provider === 'codex') {
      const requests = (await readFile(join(root, 'control-trace.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(requests.map(value => value.method), ['initialize', 'initialized', 'thread/resume', 'thread/compact/start']);
      assert.equal(requests[2].params.excludeTurns, true);
      assert.equal(requests[2].params.model, 'fixture-model');
      assert.equal(requests[2].params.approvalPolicy, 'never');
    }
  });
});

test('Claude compaction is an exact native command without task wrapping or model tools', () => {
  const command = createDriver({ provider: 'claude', resumeSessionId: 'session', contextMode: 'native', access: 'workspace-write', cwd: '/tmp', capabilities: ['shell', 'web_search'], shellNetworkDomains: ['example.com'], controlOptions: { focus: 'preserve decisions' } }, { claudeBin: 'claude' }).invocation;
  assert.equal(command.input, '/compact preserve decisions');
  assert.ok(!command.args.includes('--disable-slash-commands'));
  assert.ok(command.args.includes('--safe-mode'));
  assert.equal(command.args[command.args.indexOf('--tools') + 1], '');
  assert.ok(!command.args.includes('--allowedTools'));
  assert.ok(!command.args.includes('--settings'));
  assert.equal(command.args[command.args.indexOf('--resume') + 1], 'session');
});

test('Claude success without manual boundary, including auto compaction, cannot claim manual compact success', async () => {
  for (const focus of ['NO_BOUNDARY_FIXTURE', 'AUTO_BOUNDARY_FIXTURE']) await setup('claude', async (manager, first) => {
    const result = await finish(manager, await manager.control({ task_id: first.task_id, operation: 'compact', options: { focus } }));
    assert.equal(result.status, 'failed');
    assert.match(result.error, /not confirmed/);
  });
});

test('control rejects disabled models, unknown native options and unsupported clean-mode fallback before reserving a follow-up', async () => {
  await setup('codex', async (manager, first, root, policy) => {
    await assert.rejects(manager.control({ task_id: first.task_id, operation: 'compact', options: { focus: 'unsupported' } }), /Unsupported codex compact option/);
    await manager.store.locked(async () => {
      const task = await manager.store.read(first.task_id); task.contextMode = 'clean'; await manager.store.write(task);
    });
    await assert.rejects(manager.control({ task_id: first.task_id, operation: 'compact' }), /no automatic native-mode fallback/);
    await writeFile(policy, '{"version":1,"enabled":false,"models":{}}');
    await assert.rejects(manager.control({ task_id: first.task_id, operation: 'compact' }), /Model access denied/);
    assert.equal((await manager.get()).tasks.length, 1);
    assert.equal((await manager.get(first.task_id)).continued_by, undefined);
  });
});

test('Codex requires native compaction item completion and rechecks resumed model before sending compact', async () => {
  for (const behavior of ['no-boundary', 'wrong-model', 'wrong-turn']) await setup('codex', async (manager, first, root) => {
    await writeFile(join(root, 'control-behavior'), behavior);
    const result = await finish(manager, await manager.control({ task_id: first.task_id, operation: 'compact' }));
    assert.equal(result.status, 'failed');
    assert.match(result.error, behavior === 'wrong-model' ? /Model access denied/ : behavior === 'wrong-turn' ? /different turn/ : /without a contextCompaction/);
    if (behavior === 'wrong-model') assert.ok(!(await readFile(join(root, 'control-trace.jsonl'), 'utf8')).includes('thread/compact/start'));
  });
});

test('open native-control transport remains cancellable with no daemon or auto retry', async () => {
  await setup('codex', async (manager, first, root) => {
    await writeFile(join(root, 'control-behavior'), 'hang');
    const task = await manager.control({ task_id: first.task_id, operation: 'compact' });
    for (let i=0;i<50;i++) {
      try { if ((await readFile(join(root, 'control-trace.jsonl'), 'utf8')).includes('thread/compact/start')) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await manager.cancel(task.task_id);
    assert.equal((await finish(manager, task)).status, 'cancelled');
    assert.equal((await manager.get()).tasks.length, 2);
  });
});
