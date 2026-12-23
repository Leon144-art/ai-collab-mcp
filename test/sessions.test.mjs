import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Manager } from '../.test-dist/manager.js';
import { invocation, parseEvent } from '../.test-dist/providers/index.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const root = await mkdtemp(join(tmpdir(), 'ai-collab-sessions-'));
const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
await chmod(fixture, 0o755);
const managers = [];
const modelPolicyPath = await fixturePolicy(root);
async function manager() {
  const m = new Manager({ stateDir: await mkdtemp(join(root, 'state-')), modelPolicyPath, maxConcurrent: 2, codexBin: fixture, claudeBin: fixture });
  managers.push(m);
  return m;
}
const start = (m, provider, extra = {}) => m.start({ provider, cwd: root, prompt: 'session check', model: 'fixture-model', inherit_model_config: false, ...extra });
async function finish(m, task) {
  for (let i = 0; i < 100; i++) {
    const result = await m.get(task.task_id, undefined, undefined, 1);
    if (!['starting', 'running'].includes(result.status)) return result;
  }
  throw new Error('Task did not finish');
}
after(async () => {
  for (const m of managers) for (const task of (await m.get()).tasks) {
    if (['starting', 'running'].includes(task.status)) { await m.cancel(task.task_id); await finish(m, task); }
  }
  await rm(root, { recursive: true, force: true });
});

for (const provider of ['codex', 'claude']) {
  test(`${provider}: session policy, continuation state and scoped usage survive task persistence`, async () => {
    const m = await manager();
    const first = await finish(m, await start(m, provider));
    assert.equal(first.history_mode, 'new');
    assert.equal(first.can_continue, true);
    assert.equal(first.cannot_continue_reason, null);
    assert.ok(first.timing.execution_ms >= first.timing.first_event_ms);
    assert.ok(first.usage_reports.length);
    assert.ok(first.usage_reports.every(report => report.report_status === 'final'));
    const next = await m.continue({ task_id: first.task_id, prompt: 'explicit follow-up' });
    assert.equal((await m.get(first.task_id)).cannot_continue_reason, 'newer_turn_exists');
    const second = await finish(m, next);
    assert.equal(second.history_mode, 'resumed');
    assert.equal(second.session_id, first.session_id);
    assert.equal(second.can_continue, true);
    assert.equal(second.cannot_continue_reason, null);
    if (provider === 'codex') {
      assert.equal(second.usage_reports[0].scope, 'session');
      assert.equal(second.usage_reports[0].input_basis, 'includes_cache');
      assert.equal(second.usage_reports[0].input_tokens, 250); // Retain cumulative snapshot, do not sum 100+250.
      assert.equal(second.usage_reports[0].cache_write_input_tokens, undefined);
    } else {
      assert.equal(second.usage_reports[0].scope, 'turn_main_loop');
      assert.equal(second.usage_reports[0].input_basis, 'excludes_cache');
      assert.equal(second.usage_reports[0].input_tokens, 10);
      assert.equal(second.usage_reports[1].scope, 'session');
      assert.equal(second.usage_reports[1].input_tokens, 30);
    }
    assert.deepEqual((await new Manager(m.settings).get(second.task_id)).usage_reports, second.usage_reports);
    const one = await finish(m, await start(m, provider, { session_policy: 'single-use' }));
    assert.equal(one.session_policy, 'single-use');
    assert.equal(one.max_rounds, undefined);
    assert.equal(one.can_continue, false);
    assert.equal(one.cannot_continue_reason, 'single_use_session');
    await assert.rejects(m.continue({ task_id: one.task_id, prompt: 'not allowed' }), /single-use/);
    assert.equal((await m.get(one.task_id)).result, 'fixture:session check');
  });
}

test('running queries suppress bodies; long stopped answers return an index before selective retrieval', async () => {
  const m = await manager();
  const task = await start(m, 'codex', { prompt: 'LONG_FIXTURE DELAY_FIXTURE' });
  const running = await m.get(task.task_id);
  assert.equal(running.result_included, false);
  assert.equal(running.result, undefined);
  assert.equal(running.can_continue, false);
  const preview = await finish(m, task);
  assert.equal(preview.result, undefined);
  assert.ok(preview.result_index.entries.length > 1);
  assert.equal(preview.result_index.entries[0].start, 0);
  const selected = await m.get(task.task_id, undefined, undefined, 0, undefined, [preview.result_index.entries[0].id]);
  assert.equal(selected.result.length, preview.result_index.entries[0].end);
  await assert.rejects(m.get(task.task_id, 0, 2000, 0, false), /cannot be combined/);
  const status = await m.get(task.task_id, undefined, undefined, 0, false);
  assert.equal(status.result, undefined);
  assert.equal(status.output_total_chars, 30000);
  const remainder = await m.get(task.task_id, 2000, 60000, 0, true);
  assert.equal(remainder.result.length, 28000);
  assert.equal(remainder.next_offset, null);
});

test('cancellation retains the latest reported step without pretending it covers the whole run', async () => {
  const m = await manager();
  const task = await start(m, 'claude', { prompt: 'PARTIAL_USAGE_HANG_FIXTURE' });
  for (let i = 0; i < 30 && !(await m.get(task.task_id)).usage_reports; i++) await delay(100);
  await m.cancel(task.task_id);
  const result = await finish(m, task);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.usage_reports[0].scope, 'last_reported_step');
  assert.equal(result.usage_reports[0].report_status, 'interim');
  assert.equal(result.usage_reports[0].input_tokens, 10);
  assert.equal(result.can_continue, true);
  const resumed = await finish(m, await m.continue({ task_id: task.task_id, prompt: 'resume after interruption' }));
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.session_id, result.session_id);
  const failed = await finish(m, await start(m, 'codex', { prompt: 'FAIL_FIXTURE' }));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.usage_reports, null); // Unknown is not zero consumption.
  assert.equal(failed.can_continue, false);
  assert.equal(failed.cannot_continue_reason, 'missing_session_id');
});

test('single-use uses native flags and cannot accidentally resume a previous session', () => {
  for (const provider of ['codex', 'claude']) {
    const task = { provider, prompt: 'one shot', cwd: root, access: 'read-only', contextMode: 'clean', sessionPolicy: 'single-use' };
    const settings = { codexBin: 'codex', claudeBin: 'claude' };
    assert.ok(invocation(task, settings).args.includes(provider === 'codex' ? '--ephemeral' : '--no-session-persistence'));
    assert.throws(() => invocation({ ...task, resumeSessionId: 'old' }, settings), /cannot resume/);
  }
});

test('usage parser preserves reported zero, ignores malformed counts and excludes monetary estimates', () => {
  const event = parseEvent('claude', JSON.stringify({ type: 'result', usage: { input_tokens: 0, output_tokens: -1, cache_read_input_tokens: '20' }, total_cost_usd: 10 }));
  assert.equal(event.usageReports[0].input_tokens, 0);
  assert.equal(event.usageReports[0].output_tokens, undefined);
  assert.equal(event.usageReports[0].cache_read_input_tokens, undefined);
  assert.ok(!JSON.stringify(event).includes('cost'));
  assert.deepEqual(parseEvent('codex', '{"type":"turn.completed","usage":{}}'), { completed: true });
});
