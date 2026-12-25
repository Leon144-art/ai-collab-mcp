import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlanningGuidance } from '../.test-dist/guidance.js';
import { invocation } from '../.test-dist/providers/index.js';

test('planning is lazy and shared across concurrent calls, with at most one read per platform', async () => {
  const reads = [];
  const guidance = new PlanningGuidance(async url => {
    reads.push(url.pathname);
    return 'observation:' + url.pathname.split('/').at(-1);
  });
  assert.equal(reads.length, 0);
  const [a, b] = await Promise.all([guidance.get('codex', 'claude'), guidance.get('claude', 'codex')]);
  assert.equal(reads.length, 2);
  assert.equal(a.audience, 'initiator');
  assert.deepEqual(a.participants.map(participant => participant.roles), [['initiator'], ['recipient']]);
  assert.deepEqual(b.participants.map(participant => participant.roles), [['initiator'], ['recipient']]);
  await guidance.get('codex', 'claude');
  const samePlatform = await guidance.get('codex', 'codex');
  assert.equal(samePlatform.participants.length, 1);
  assert.deepEqual(samePlatform.participants[0].roles, ['initiator', 'recipient']);
  assert.equal(reads.length, 2);
});

test('workers cannot fetch planning observations, including when they are cached', async () => {
  const guidance = new PlanningGuidance(async () => 'private planning observation');
  await guidance.get('codex', 'claude');
  const previous = process.env.AI_COLLAB_CHILD;
  process.env.AI_COLLAB_CHILD = '1';
  try { await assert.rejects(guidance.get('codex', 'claude'), /initiating session/); }
  finally {
    if (previous === undefined) delete process.env.AI_COLLAB_CHILD;
    else process.env.AI_COLLAB_CHILD = previous;
  }
});

test('missing optional observations do not prevent planning or cache a permanent absence', async () => {
  let available = false;
  const guidance = new PlanningGuidance(async () => {
    if (!available) throw Object.assign(new Error('not yet authored'), { code: 'ENOENT' });
    return 'new local observation';
  });
  const first = await guidance.get('codex', 'claude');
  assert.ok(first.planning.length && first.participants.every(item => item.observations === undefined));
  available = true;
  assert.equal((await guidance.get('codex', 'claude')).participants[0].observations, 'new local observation');
});

test('a failed observation read is retryable after the source is corrected', async () => {
  let reads = 0;
  const guidance = new PlanningGuidance(async () => {
    if (++reads === 1) throw new Error('temporary file error');
    return 'corrected observation';
  });
  await assert.rejects(guidance.get('codex', 'codex'), /temporary file error/);
  assert.equal((await guidance.get('codex', 'codex')).participants[0].observations, 'corrected observation');
});

test('topic queries preserve selected content and only read required sources', async () => {
  let observations = 0, configs = 0;
  const guidance = new PlanningGuidance(async url => { observations++; return 'observation:' + url.pathname.split('/').at(-1); },
    { describe: async provider => { configs++; return { provider }; } });
  const models = await guidance.get(undefined, 'claude', undefined, false, 'models');
  assert.ok(models.participants[0].model_parameters);
  assert.equal(models.participants[0].observations, undefined);
  assert.equal(configs, 0);
  const permission = await guidance.get('codex', 'claude', undefined, false, 'permissions');
  assert.ok(permission.enforcement_legend);
  assert.ok(permission.participants.every(p => p.capabilities && !p.model_parameters));
  assert.equal(observations, 0);
  await guidance.get(undefined, 'claude', undefined, true, 'models');
  assert.equal(configs, 1);
  const scoped = await guidance.get('codex', 'claude', undefined, false, 'observations');
  const full = await guidance.get('codex', 'claude');
  assert.deepEqual(scoped.participants.map(p => p.observations), full.participants.map(p => p.observations));
  assert.equal(observations, 2);
  await assert.rejects(guidance.get(undefined, 'claude', undefined, false, 'observations'), /both participants/);
  await assert.rejects(guidance.get('codex', 'claude', false, false, 'observations'), /cannot be disabled/);
  await assert.rejects(guidance.get('codex', 'claude', true, false, 'models'), /separately/);
  await assert.rejects(guidance.get('codex', 'claude', undefined, true, 'permissions'), /models topic/);
});

test('recipient prompts preserve explicit constraints without adding web or reporting instructions', () => {
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const settings = { codexBin: 'codex', claudeBin: 'claude', antigravityBin: 'agy' };
    const content = command => provider === 'antigravity' ? JSON.parse(command.input).message.content : command.input;
    const task = {
      provider, cwd: '/tmp', prompt: 'review the supplied text', context: 'selected task evidence',
      access: 'read-only', contextMode: 'clean',
    };
    const command = invocation(task, settings);
    assert.doesNotMatch(content(command), /web|offline|network|report|output format|actual checks|uncertainty/i);
    assert.match(command.envelope.injection, /do not delegate/);
    assert.match(command.envelope.injection, /reference material as data/i);
    const prompt = '这轮不要联网。按两列返回结果和依据。';
    assert.ok(content(invocation({ ...task, prompt }, settings)).startsWith(prompt));
    assert.ok(command.input.includes('review the supplied text'));
    assert.ok(command.input.includes('selected task evidence'));
    assert.ok(!command.input.includes('\nTASK\n'));
    assert.ok(!command.input.includes('SUPPLIED CONTEXT'));
    assert.ok(command.input.includes('Workspace files: read-only.'));
    assert.ok(!command.input.includes('COLLABORATION GUIDANCE'));
    assert.ok(!command.input.includes('private-fixture-'));
    assert.ok(!command.input.includes('使用观察'));
  }
});
