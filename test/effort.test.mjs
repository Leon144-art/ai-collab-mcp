import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEffortHelp } from '../.test-dist/effort.js';
import { ModelConfiguration } from '../.test-dist/model-config.js';
import { Manager, startSchema } from '../.test-dist/manager.js';
import { invocation } from '../.test-dist/providers/index.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'collab-effort-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('help discovery only accepts complete choices on the effort option', () => {
  assert.deepEqual(parseEffortHelp('  --effort <level>   Current session\n    (quick, balanced,\n    very-deep, quick)\n  --other (no, yes)'),
    ['quick', 'balanced', 'very-deep']);
  assert.deepEqual(parseEffortHelp('  \x1b[1m--effort\x1b[0m (lite|new.2)\r\n  --other (a|b)'), ['lite', 'new.2']);
  assert.deepEqual(parseEffortHelp('-e, --effort [choices: "a", "b"]'), ['a', 'b']);
  for (const help of ['--effort-mode (x|y)', '--effort <level>\n --different (x|y)', '--effort (one|--flag)', 'set --effort (x|y)', '--effort (a|b]']) {
    assert.equal(parseEffortHelp(help), undefined);
  }
  for (const effort of ['--flag', 'x y', 'bad\n', 'a'.repeat(65)]) {
    assert.equal(startSchema.safeParse({ provider: 'codex', prompt: 'x', cwd: '/tmp', model: 'fixture-model', effort }).success, false);
  }
});

test('Codex follows exact model metadata changes without loading personal settings', async t => {
  const root = await temp(t);
  const cfg = new ModelConfiguration(undefined, { CODEX_HOME: root }, root);
  const lookup = () => cfg.efforts('codex', 'future-model');
  const choose = effort => cfg.resolve('codex', { model: 'future-model', effort, inheritModelConfig: false });
  await writeFile(join(root, 'config.toml'), 'broken = [');
  assert.equal((await lookup()).scope, 'unknown');
  assert.equal((await choose('provider-choice')).effort, 'provider-choice');
  const replace = async levels => {
    await writeFile(join(root, 'next'), JSON.stringify({ models: [
      { slug: 'future-model', supported_reasoning_levels: levels },
      { slug: 'other', supported_reasoning_levels: ['private-to-other'] },
    ] }));
    await rename(join(root, 'next'), join(root, 'models_cache.json'));
  };
  await replace([{ effort: 'light' }, 'heavy', 'light', { effort: '--flag' }]);
  assert.deepEqual((await lookup()).effort_levels, ['light', 'heavy']);
  await assert.rejects(choose('private-to-other'), /does not advertise/);
  await replace(['new-tier']);
  assert.deepEqual((await lookup()).effort_levels, ['new-tier']);
  assert.equal((await choose('new-tier')).effort, 'new-tier');
  await assert.rejects(choose('heavy'), /new-tier/);
  await replace([{ futureField: 'new-tier' }]);
  assert.equal((await lookup()).scope, 'unknown');
  await replace([]);
  await assert.rejects(choose('heavy'), /Omit effort/);
  await assert.rejects(cfg.resolve('codex', { model: 'future-model' }), /Cannot parse model configuration/);
});

test('CLI help is lazy, coalesced, refreshed after a binary update, and isolated per provider', async t => {
  const root = await temp(t);
  const bin = join(root, 'claude');
  await writeFile(bin, 'one');
  const calls = [];
  let help = '--effort (quick|deep)';
  const cfg = new ModelConfiguration(async () => '{}', { AI_COLLAB_CLAUDE_BIN: bin }, root, undefined,
    async command => { calls.push(command); return help; });
  const pick = effort => cfg.resolve('claude', { model: 'fixture-model', effort, inheritModelConfig: false });
  await pick();
  const manager = new Manager({ stateDir: join(root, 'state'), modelPolicyPath: await fixturePolicy(root), maxConcurrent: 1 }, cfg);
  await assert.rejects(manager.start({ cwd: root, prompt: 'x', provider: 'claude', model: 'unapproved', effort: 'deep' }), /not explicitly allowed/);
  assert.deepEqual(calls, []);
  await Promise.all(Array.from({ length: 20 }, () => pick('deep')));
  await pick('quick');
  assert.deepEqual(calls, [bin]);
  help = '--effort (new|next)';
  await writeFile(join(root, 'new'), 'two');
  await rename(join(root, 'new'), bin);
  assert.equal((await pick('new')).effort, 'new');
  await assert.rejects(pick('deep'), /Unsupported claude effort/);
  await cfg.resolve('antigravity', { model: 'fixture-model', effort: 'next' });
  assert.deepEqual(calls, [bin, bin, 'agy']);
});

test('missing CLI metadata is reported as unknown, never mapped to a different effort or probed in a loop', async () => {
  let reads = 0;
  const cfg = new ModelConfiguration(async () => '{}', {}, '/fake-home', undefined, async () => { reads++; throw new Error('unavailable'); });
  const info = await cfg.efforts('claude', 'test-model');
  assert.equal(info.scope, 'unknown');
  assert.equal(info.effort_levels, null);
  assert.equal((await cfg.resolve('claude', { model: 'test-model', effort: 'explicit' })).effort, 'explicit');
  assert.equal(reads, 1);
});

test('fresh metadata reaches native arguments, including after CLI cache expiry', async t => {
  let now = 0, calls = 0;
  t.mock.method(performance, 'now', () => now);
  const cfg = new ModelConfiguration(async () => JSON.stringify({ models: [
    { id: 'model-x', supportedReasoningEfforts: [{ reasoningEffort: 'next-level' }] },
  ] }), {}, '/fake', undefined, async () => {
    calls++;
    return now === 0 ? '--effort (old|deep)' : '--effort (deep|next-level)';
  });
  assert.deepEqual((await cfg.efforts('claude', 'model-x')).effort_levels, ['old', 'deep']);
  now = 299_999;
  await cfg.efforts('claude', 'model-x');
  assert.equal(calls, 1);
  now = 300_001;
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const params = await cfg.resolve(provider, { model: 'model-x', effort: 'next-level', inheritModelConfig: false });
    const { args } = invocation({ provider, cwd: '/tmp', prompt: 'test', access: 'read-only', contextMode: 'clean', ...params }, {});
    if (provider === 'codex') assert.ok(args.includes('model_reasoning_effort="next-level"'));
    else assert.equal(args[args.indexOf('--effort') + 1], 'next-level');
  }
  assert.equal(calls, 3);
});

test('agy uses discovered levels for fixed IDs and variant groups without listing models on launches', async () => {
  let listings = 0;
  const cfg = new ModelConfiguration(async () => '{}', {}, '/fake-home',
    async () => { listings++; return [
      { id: 'gen-2-deep', label: 'Gen 2 (Deep)' },
      { id: 'gen-2-very-deep', label: 'Gen 2 (Very Deep)' },
      { id: 'other-2-light', label: 'Other 2 (Light)' },
    ]; }, async () => '--effort (light|deep|very-deep)');
  const pick = effort => cfg.resolve('antigravity', { model: 'gen-2-very-deep', effort });
  assert.equal((await pick('very-deep')).effort, 'very-deep');
  await assert.rejects(pick('deep'), /conflicts/);
  assert.equal(listings, 0);
  const levels = await cfg.efforts('antigravity', 'gen-2');
  assert.equal(levels.scope, 'listed_variants');
  assert.deepEqual(levels.effort_levels, ['deep', 'very-deep']);
  assert.deepEqual((await cfg.efforts('antigravity', 'gen-2-very-deep')).effort_levels, ['very-deep']);
  assert.equal(listings, 1);
});
