import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ModelConfiguration } from '../.test-dist/model-config.js';
import { PlanningGuidance } from '../.test-dist/guidance.js';
import { modelReport } from '../.test-dist/routing.js';
import { Manager } from '../.test-dist/manager.js';
import { invocation } from '../.test-dist/providers/index.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

test('model reports distinguish aliases, missing evidence and different CLI IDs', () => {
  assert.equal(modelReport({model:'one'}),'unreported');
  assert.equal(modelReport({reportedModel:'one'}),'reported');
  assert.equal(modelReport({requestedModel:'alias',model:'one',reportedModel:'one'}),'matched');
  assert.equal(modelReport({requestedModel:'alias',model:'one',reportedModel:'alias'}),'different');
});

const files = {
  'config.toml': 'model="gpt-test"\nmodel_reasoning_effort="high"\nmodel_verbosity="low"\nmodel_auto_compact_token_limit=120000\napi_key="SECRET_MUST_NOT_LEAK"\n',
  'models_cache.json': JSON.stringify({ identity: 'SECRET_MUST_NOT_LEAK', models: [{ slug: 'gpt-test', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }], support_verbosity: true }] }),
  'settings.json': JSON.stringify({ effortLevel: 'high', hooks: { SECRET_MUST_NOT_LEAK: true }, env: { ANTHROPIC_API_KEY: 'SECRET_MUST_NOT_LEAK' }, modelSettings: { 'claude-opus-5-5': { effortLevel: 'high', autoCompactWindow: 400000 }, 'claude-sonnet-5-5': { autoCompactWindow: 400000 } } }),
};
function configuration(env = {}) {
  const reads = [];
  const value = new ModelConfiguration(async path => { reads.push(path); return files[basename(path)]; }, env, '/fake-home',
    undefined, async () => '  --effort <level>  Effort for the current session\n                    (low, medium, high)');
  return { value, reads };
}

test('model-only inheritance, explicit overrides and cached metadata exclude credentials and hooks', async () => {
  const { value, reads } = configuration();
  const codex = await value.resolve('codex', { effort: 'medium' });
  assert.equal(codex.model, 'gpt-test');
  assert.equal(codex.effort, 'medium');
  assert.equal(codex.verbosity, 'low');
  assert.equal(codex.autoCompactTokens, 120000);
  assert.equal(codex.modelConfigSources.effort, 'task');
  assert.equal(codex.modelConfigSources.model, 'saved_model_defaults');
  const claude = await value.resolve('claude', { model: 'opus', effort: 'medium' });
  assert.equal(claude.model, 'claude-opus-5-5');
  assert.equal(claude.effort, 'medium');
  assert.equal(claude.autoCompactTokens, 400000);
  assert.equal(claude.modelConfigSources.autoCompactTokens, 'saved_model_settings');
  assert.equal((await value.resolve('claude', { model: 'opus' })).effort, 'high');
  await value.describe('codex');
  const description = await value.describe('claude');
  assert.equal(reads.length, 3);
  assert.ok(!JSON.stringify([codex, claude, description]).includes('SECRET_MUST_NOT_LEAK'));
});

test('unknown platforms never probe a different CLI for effort levels', async () => {
  let probes = 0;
  const config = new ModelConfiguration(async () => '{}', {}, '/tmp',
    async () => { probes++; return []; }, async () => { probes++; return ''; });
  await assert.rejects(config.efforts('other', 'same-model'), /not integrated/);
  assert.equal(probes, 0);
});

test('format discovery performs no config reads unless explicitly requested', async () => {
  const { value, reads } = configuration();
  let observations = 0;
  const guidance = new PlanningGuidance(async () => { observations++; return 'observation'; }, value);
  const catalog = await guidance.get(undefined, 'claude');
  assert.equal(catalog.participants[0].model_parameters.effort_levels, undefined);
  assert.match(catalog.participants[0].model_parameters.model_support, /topic=efforts/);
  assert.deepEqual((await value.efforts('claude', 'opus')).effort_levels, ['low', 'medium', 'high']);
  assert.equal(reads.length, 0);
  const configured = await guidance.get(undefined, 'claude', undefined, true);
  assert.ok(configured.participants[0].local_model_configuration.per_model['claude-opus-5-5']);
  await guidance.get(undefined, 'claude', undefined, true);
  assert.equal(reads.length, 1);
  assert.equal(observations, 0);
});

test('explicit platform defaults skip model-config I/O and platform-specific values are validated', async () => {
  const { value, reads } = configuration();
  await value.resolve('claude', { model: 'sonnet', effort: 'medium', inheritModelConfig: false });
  assert.equal(reads.length, 0);
  await assert.rejects(value.resolve('claude', { effort: 'ultra', inheritModelConfig: false }), /Unsupported/);
  await assert.rejects(value.resolve('claude', { verbosity: 'high', inheritModelConfig: false }), /does not expose/);
  await assert.rejects(value.resolve('claude', { autoCompactTokens: 100, inheritModelConfig: false }), /auto_compact_tokens/);
  await assert.rejects(value.resolve('codex', { effort: 'max' }), /does not advertise/);
  await assert.rejects(value.resolve('codex', { model: '--dangerously-bypass-approvals-and-sandbox' }), /Invalid model ID/);
});

test('Claude effort overrides inherited environment while explicit auto/unset remain native defaults', async () => {
  const { value } = configuration({ CLAUDE_CODE_EFFORT_LEVEL: 'high' });
  const selected = await value.resolve('claude', { model: 'sonnet', effort: 'medium' });
  const command = invocation({ provider: 'claude', cwd: '/tmp', prompt: 'test', access: 'read-only', contextMode: 'clean', ...selected }, { codexBin: 'codex', claudeBin: 'claude' });
  assert.equal(command.args[command.args.indexOf('--effort') + 1], 'medium');
  assert.equal(command.env.CLAUDE_CODE_EFFORT_LEVEL, 'medium');
  assert.equal(command.args[command.args.indexOf('--autocompact') + 1], '400000');
  const automatic = await configuration({ CLAUDE_CODE_EFFORT_LEVEL: 'auto' }).value.resolve('claude', { model: 'opus' });
  assert.equal(automatic.effort, undefined);
  const codex = await value.resolve('codex', { effort: 'medium', reasoningSummary: 'concise' });
  const c = invocation({ provider: 'codex', cwd: '/tmp', prompt: 'test', access: 'read-only', contextMode: 'clean', ...codex }, { codexBin: 'codex', claudeBin: 'claude' });
  assert.ok(c.args.includes('model_reasoning_effort="medium"'));
  assert.ok(c.args.includes('model_reasoning_summary="concise"'));
});

const root = await mkdtemp(join(tmpdir(), 'ai-collab-models-'));
const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
await chmod(fixture, 0o755);
after(() => rm(root, { recursive: true, force: true }));
async function finish(manager, task) {
  for (let i = 0; i < 30; i++) {
    const result = await manager.get(task.task_id, 0, 60000, 1);
    if (!['starting', 'running'].includes(result.status)) return result;
  }
  throw new Error('Model fixture timed out');
}

test('continuation reuses model snapshot after restart without rereading changed defaults', async () => {
  const settings = { stateDir: join(root, 'state'), modelPolicyPath: await fixturePolicy(root), maxConcurrent: 2, codexBin: fixture, claudeBin: fixture };
  const firstManager = new Manager(settings, configuration({ CLAUDE_CODE_EFFORT_LEVEL: 'high' }).value);
  const first = await finish(firstManager, await firstManager.start({ provider: 'claude', cwd: root, prompt: 'ECHO_ARGS_FIXTURE', model: 'opus', effort: 'medium' }));
  assert.equal(first.status, 'completed');
  assert.equal(first.model_parameters.reported_model, 'claude-opus-5-5');
  const neverRead = new ModelConfiguration(async () => { throw new Error('must not read changed defaults'); }, {}, '/different-home');
  const resumed = new Manager(settings, neverRead);
  const second = await finish(resumed, await resumed.continue({ task_id: first.task_id, prompt: 'ECHO_ARGS_FIXTURE' }));
  assert.equal(second.status, 'completed');
  const args = JSON.parse(second.result);
  assert.equal(args.effortEnvironment, 'medium');
  assert.equal(args.args[args.args.indexOf('--model') + 1], 'claude-opus-5-5');
  assert.equal(second.model_parameters.effort, 'medium');
  assert.equal(second.model_parameters.auto_compact_tokens, 400000);
  assert.equal(second.model_parameters.snapshot_captured, true);
});

test('effort overrides use the original session, cached metadata outside the lock and no new defaults', async () => {
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const home = await mkdtemp(join(root, 'resume-'));
    const settings = { stateDir: join(home, 'state'), modelPolicyPath: await fixturePolicy(home),
      maxConcurrent: 1, codexBin: fixture, claudeBin: fixture, antigravityBin: fixture };
    const prompt = 'ECHO_ARGS_FIXTURE';
    const initial = new Manager(settings, configuration({ CLAUDE_CODE_EFFORT_LEVEL: 'low' }).value);
    // Check the actual CLI flags here. ACP negotiates the variant separately.
    const first = await finish(initial, await initial.start({ provider, cwd: home, prompt,
      ...(provider === 'antigravity' ? { approval_mode: 'deny' } : {}),
      model: provider === 'claude' ? 'opus' : 'fixture-model', effort: provider === 'claude' ? undefined : 'low' }));
    assert.equal(first.status, 'completed', first.error);
    assert.equal(first.model_parameters.effort, 'low');
    const probes = [];
    let locked = false;
    const config = new ModelConfiguration(async path => {
      probes.push([basename(path), locked]);
      return JSON.stringify({ models: [{ slug: 'fixture-model', supported_reasoning_levels: ['low', 'high'] }] });
    }, {}, home, undefined, async () => { probes.push(['help', locked]); return '--effort (low|high)'; });
    const manager = new Manager(settings, config);
    const lock = manager.store.locked.bind(manager.store);
    manager.store.locked = fn => lock(async () => {
      locked = true;
      try { return await fn(); } finally { locked = false; }
    });
    const turn = { task_id: first.task_id, prompt };
    await assert.rejects(manager.continue({ ...turn, effort: 'invalid' }), /effort/);
    const second = await finish(manager, await manager.continue({ ...turn, effort: 'high' }));
    assert.deepEqual(probes, [[provider === 'codex' ? 'models_cache.json' : 'help', false]]);
    // Ordinary continuations must not even consult the effort cache.
    config.resolve = () => assert.fail('unexpected model lookup');
    const third = await finish(manager, await manager.continue({ task_id: second.task_id, prompt }));
    for (const answer of [second, third]) {
      assert.equal(answer.status, 'completed');
      assert.equal(answer.session_id, first.session_id);
      assert.equal(answer.history_mode, 'resumed');
      assert.deepEqual(answer.model_parameters, { ...first.model_parameters, effort: 'high',
        sources: { ...first.model_parameters.sources, effort: 'task' } });
      const { args, effortEnvironment } = JSON.parse(answer.result);
      if (provider === 'codex') assert.ok(args.includes('model_reasoning_effort="high"'));
      else assert.equal(args[args.indexOf('--effort') + 1], 'high');
      if (provider === 'claude') assert.equal(effortEnvironment, 'high');
    }
    assert.equal((await manager.get(first.task_id)).model_parameters.effort, 'low');
  }
});

test('default ACP review changes effort on resume and retains the selected variant', async () => {
  const home = await mkdtemp(join(root, 'acp-'));
  const modelPolicyPath = join(home, 'model-policy.json');
  // The worker checks both the requested base model and the variant reported by ACP.
  await writeFile(modelPolicyPath, JSON.stringify({ version: 1, enabled: true, models: {
    antigravity: { 'fixture-model': true, 'fixture-model-low': true, 'fixture-model-high': true },
  } }));
  const manager = new Manager({ stateDir: join(home, 'state'), modelPolicyPath, maxConcurrent: 1,
    antigravityBin: fixture }, configuration().value);
  const first = await finish(manager, await manager.start({ provider: 'antigravity', cwd: home,
    model: 'fixture-model', effort: 'low', prompt: 'first' }));
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.transport, 'acp');
  assert.equal(first.approval_mode, 'review');
  assert.ok(first.session_id);
  assert.equal(first.model_parameters.reported_model, 'fixture-model-low');
  let task = first;
  for (const turn of [{ prompt: 'change effort', effort: 'high' }, { prompt: 'keep effort' }]) {
    task = await finish(manager, await manager.continue({ task_id: task.task_id, ...turn }));
    assert.equal(task.status, 'completed', task.error);
    assert.equal(task.session_id, first.session_id);
    assert.equal(task.transport, 'acp');
    assert.equal(task.model_parameters.effort, 'high');
    assert.equal(task.model_parameters.reported_model, 'fixture-model-high');
  }
});

for (const channel of ['headless', 'acp']) test(`Antigravity ${channel}: an effort change cannot bypass policy or switch a fixed variant`, async () => {
  const home = await mkdtemp(join(root, 'fixed-'));
  const modelPolicyPath = await fixturePolicy(home);
  let probes = 0;
  const config = new ModelConfiguration(async () => '{}', {}, home, undefined,
    async () => { probes++; return '--effort (low|high)'; });
  const manager = new Manager({ stateDir: join(home, 'state'), modelPolicyPath, maxConcurrent: 1, antigravityBin: fixture }, config);
  const first = await finish(manager, await manager.start({ provider: 'antigravity', cwd: home,
    ...(channel === 'headless' ? { approval_mode: 'deny' } : {}),
    model: 'gemini-4-hydrogen-low', prompt: 'first', inherit_model_config: false }));
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.transport, channel === 'acp' ? 'acp' : undefined);
  assert.equal(first.model_parameters.reported_model, 'gemini-4-hydrogen-low');
  const next = { task_id: first.task_id, effort: 'high', prompt: 'second' };
  await writeFile(modelPolicyPath, JSON.stringify({ version: 1, enabled: false, models: {} }));
  await assert.rejects(manager.continue(next), /Model access denied/);
  assert.equal(probes, 0);
  await fixturePolicy(home);
  await assert.rejects(manager.continue(next), /conflicts with effort/);
  assert.equal(probes, 1);
  assert.equal((await manager.get(first.task_id)).can_continue, true);
});

test('new local models are discoverable in-process but never silently selected or authorized', async () => {
  const home = await mkdtemp(join(root, 'refresh-'));
  const env = { CODEX_HOME: home, CLAUDE_CONFIG_DIR: home };
  const config = new ModelConfiguration(undefined, env, home);
  const policy = await fixturePolicy(home);
  const manager = new Manager({ stateDir: join(home, 'state'), modelPolicyPath: policy, maxConcurrent: 1, codexBin: fixture, claudeBin: fixture }, config);
  const input = { provider: 'codex', prompt: 'ECHO_ARGS_FIXTURE', cwd: home };
  const update = async (file, body) => {
    await writeFile(join(home, file + '.tmp'), body);
    await rename(join(home, file + '.tmp'), join(home, file));
  };
  await update('config.toml', 'model="fixture-model"\nmodel_reasoning_effort="low"\n');
  const old = await finish(manager, await manager.start({ ...input, model: 'fixture-model' }));
  assert.equal(old.model_parameters.effort, 'low');
  await assert.rejects(manager.start(input), /explicit resolved model ID/);
  await update('config.toml', 'model="new-local-id"\nmodel_reasoning_effort="medium"\n');
  await update('models_cache.json', JSON.stringify({ models: [{ slug: 'new-local-id' }, { slug: 'brand-new' }] }));
  const discovery = (await manager.targets('codex', true)).targets[0];
  assert.deepEqual(discovery.allowed, ['fixture-model']);
  assert.equal(discovery.saved_default, 'new-local-id');
  assert.equal(discovery.default_allowed, false);
  assert.deepEqual(discovery.local_not_allowed, ['new-local-id', 'brand-new']);
  await assert.rejects(manager.start({ ...input, model: 'new-local-id' }), /not explicitly allowed/);
  assert.equal((await manager.get()).tasks.length, 1);
  const resumed = await finish(manager, await manager.continue({ task_id: old.task_id, prompt: 'same previous choice' }));
  assert.equal(resumed.model_parameters.model, 'fixture-model');
  assert.equal(resumed.model_parameters.effort, 'low');
  const fresh = await finish(manager, await manager.start({ ...input, model: 'fixture-model' }));
  assert.equal(fresh.model_parameters.effort, 'medium');
  await update('settings.json', JSON.stringify({ modelSettings: { 'claude-opus-7-0': {} } }));
  assert.equal((await config.resolve('claude', { model: 'opus' })).model, 'claude-opus-7-0');
  await update('settings.json', JSON.stringify({ modelSettings: { 'claude-opus-7-0': {}, 'claude-opus-7-1': {} } }));
  assert.equal((await config.describe('claude')).aliases.opus, undefined);
  await assert.rejects(manager.start({ ...input, provider: 'claude', model: 'opus' }), /explicit resolved model ID/);
  await update('settings.json', JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-7-1' } }));
  assert.equal((await config.resolve('claude', { model: 'opus' })).model, 'claude-opus-7-1');
  await rm(join(home, 'settings.json'));
  assert.deepEqual((await config.describe('claude')).aliases, {});
});

test('malformed model configuration reports a path without echoing unrelated content', async () => {
  const value = new ModelConfiguration(async () => 'invalid TOML SECRET_MUST_NOT_LEAK', {}, '/fake-home');
  await assert.rejects(value.describe('codex'), error => /Cannot parse/.test(error.message) && !error.message.includes('SECRET_MUST_NOT_LEAK'));
});
