import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Manager } from '../.test-dist/manager.js';
import { ModelPolicy } from '../.test-dist/model-policy.js';
import { alive } from '../.test-dist/store.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
const disabled = { version: 1, enabled: false, models: {} };
async function setup(run) {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-policy-'));
  const modelPolicyPath = await fixturePolicy(root);
  const manager = new Manager({ stateDir: join(root, 'state'), modelPolicyPath, maxConcurrent: 2, codexBin: fixture, claudeBin: fixture });
  try { await run(manager, root, modelPolicyPath); }
  finally {
    for (const task of (await manager.get()).tasks) {
      if (['starting', 'running'].includes(task.status)) {
        await manager.cancel(task.task_id);
        await finish(manager, task);
      }
    }
    await rm(root, { recursive: true, force: true });
  }
}
const start = (manager, root, extra = {}) => manager.start({ provider: 'codex', cwd: root, prompt: 'CHILD_MARKER_FIXTURE', model: 'fixture-model', inherit_model_config: false, ...extra });
async function finish(manager, task) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    const result = await manager.get(task.task_id, 0, 2000, 1);
    if (!['starting', 'running'].includes(result.status)) return result;
  }
  throw new Error('Policy fixture did not terminate');
}

test('missing, invalid, oversized and ambiguous policies fail closed', async () => {
  await setup(async (manager, root, path) => {
    const gate = new ModelPolicy(path);
    await rm(path);
    await assert.rejects(gate.assertAllowed('codex', 'fixture-model'), /Model access denied/);
    assert.equal((await gate.describe()).enabled, false);
    for (const value of ['not json', 'x'.repeat(65537), JSON.stringify({ ...disabled, enabled: 'true' }), JSON.stringify({ ...disabled, version: 2 }),
      JSON.stringify({ ...disabled, bypass: true }), JSON.stringify({ ...disabled, models: { codex: { opus: true } } })]) {
      await writeFile(path, value);
      await assert.rejects(start(manager, root), /Model access denied/);
    }
    await assert.rejects(access(manager.settings.stateDir), { code: 'ENOENT' });
    await assert.rejects(access(join(root, 'child-marker.txt')), { code: 'ENOENT' });
  });
});

test('global and per-model switches reject starts, aliases, missing defaults and unknown IDs', async () => {
  await setup(async (manager, root, path) => {
    await writeFile(path, JSON.stringify(disabled));
    await assert.rejects(start(manager, root), /collaboration is disabled/);
    await writeFile(path, JSON.stringify({ version: 1, enabled: true, models: { codex: { 'fixture-model': false }, claude: { 'claude-opus-5-5': false } } }));
    await assert.rejects(start(manager, root), /disabled or not explicitly allowed/);
    await assert.rejects(start(manager, root, { provider: 'claude', model: 'opus' }), /explicit resolved model ID/);
    await assert.rejects(start(manager, root, { provider: 'claude', model: 'claude-opus-5-5' }), /claude-opus-5-5 is disabled/);
    await assert.rejects(start(manager, root, { model: 'unknown-model' }), /not explicitly allowed/);
    await assert.rejects(start(manager, root, { model: undefined }), /explicit resolved model ID/);
    await assert.rejects(access(manager.settings.stateDir), { code: 'ENOENT' });
  });
});

test('disable applies immediately to continuations; reads and cancellation remain available', async () => {
  await setup(async (manager, root, path) => {
    const first = await finish(manager, await start(manager, root));
    assert.equal(first.status, 'completed');
    await writeFile(path, JSON.stringify(disabled));
    await assert.rejects(manager.continue({ task_id: first.task_id, prompt: 'must not run' }), /collaboration is disabled/);
    assert.equal((await manager.get(first.task_id)).result, first.result);
    assert.equal((await manager.get(first.task_id)).continued_by, undefined);
    assert.equal((await manager.get(first.task_id)).cannot_continue_reason, 'model_access_denied');
    assert.equal((await manager.get()).tasks[0].can_continue, false);
    assert.equal((await manager.cancel(first.task_id)).cancellation_requested, false);
    // Editing the external test policy is the only way to enable this existing manager again.
    await fixturePolicy(root);
    assert.equal((await finish(manager, await manager.continue({ task_id: first.task_id, prompt: 'allowed again' }))).status, 'completed');
  });
});

test('worker checks policy again after manager acceptance and before invoking any CLI', async () => {
  await setup(async (manager, root, path) => {
    const original = manager.modelPolicy.assertAllowed.bind(manager.modelPolicy);
    manager.modelPolicy.assertAllowed = async (...args) => {
      const policy = await original(...args);
      await writeFile(path, JSON.stringify(disabled));
      return policy;
    };
    const result = await finish(manager, await start(manager, root));
    assert.equal(result.status, 'failed');
    assert.match(result.error, /collaboration is disabled/);
    await assert.rejects(access(join(root, 'child-marker.txt')), { code: 'ENOENT' });
  });
});

test('disabling or removing policy stops active provider processes and survives manager reconnect', async () => {
  for (const invalidate of [path => writeFile(path, JSON.stringify(disabled)), path => rm(path)]) {
    await setup(async (manager, root, path) => {
      const task = await start(manager, root, { prompt: 'HANG_FIXTURE CHILD_MARKER_FIXTURE POLICY_PID_FIXTURE' });
      const deadline = performance.now() + 5000;
      while (true) {
        try { await access(join(root, 'policy-provider.pid')); break; } catch {}
        assert.ok(performance.now() < deadline, 'fake CLI did not start');
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      const providerPid = Number(await readFile(join(root, 'policy-provider.pid'), 'utf8'));
      await invalidate(path);
      const reconnected = new Manager(manager.settings);
      const result = await finish(reconnected, task);
      assert.equal(result.status, 'failed');
      assert.match(result.error, /Model access denied/);
      assert.equal(alive(providerPid), false);
      await assert.rejects(start(reconnected, root), /Model access denied/);
    });
  }
});

test('operation ceilings only narrow authorizations, including renewed and card requests', async () => {
  await setup(async (manager, root, path) => {
    const config = JSON.parse(await readFile(path, 'utf8'));
    const set = limits => writeFile(path, JSON.stringify({...config, limits}));
    for (const provider of ['antigravity','codex']) {
      for (const ceiling of ['workspace_write','web_tools']) {
        const restricted = {...config,limits:{global:{[ceiling]:false}}};
        const check = (approvalMode,capabilities) => manager.modelPolicy.check(restricted,provider,'fixture-model',
          {approvalMode,access:'read-only',capabilities});
        assert.throws(()=>check('auto',['shell']),new RegExp(ceiling));
        assert.doesNotThrow(()=>check('review',['shell']));
        if (provider==='antigravity') assert.doesNotThrow(()=>check('auto',[]));
      }
    }
    for (const bad of [null, {all:{}}, {global:{shell:0}}, {global:{web:false}},
      {providers:{unknown:{}}}, {models:{claude:{opus:{shell:false}}}}]) {
      await set(bad);
      await assert.rejects(start(manager,root), /Model access denied/);
    }
    await set({global:{workspace_write:false}, providers:{claude:{shell:false}}, models:{
      claude:{'fixture-model':{workspace_write:true,shell:true,native_context:false}},
      codex:{'fixture-model':{shell:false}},
    }});
    const targets = (await manager.targets('claude')).targets[0];
    assert.deepEqual(targets.limits['fixture-model'],{workspace_write:false,shell:false,native_context:false});
    await assert.rejects(start(manager,root), /cannot use shell/);
    const launch = extra => start(manager,root,{provider:'claude', ...extra});
    await assert.rejects(launch({access:'workspace-write'}),/workspace_write/);
    await assert.rejects(launch({context_mode:'native'}),/native_context/);
    await assert.rejects(launch({capabilities:['shell']}),/shell/);
    await assert.rejects(launch({model:'other-model'}),/not explicitly allowed/);
    await assert.rejects(access(manager.settings.stateDir),{code:'ENOENT'});
    const first = await finish(manager, await launch({}));
    assert.deepEqual(first.capabilities,['web_search','web_fetch']);
    await set({global:{web_tools:false}});
    const next = {task_id:first.task_id,prompt:'follow-up'};
    await assert.rejects(manager.continue({...next,web:true}),/web_tools/);
    await assert.rejects(manager.continue({...next,capabilities:['web_fetch']}),/web_tools/);
    const target = {conversationId:first.task_id,taskId:first.task_id,round:1};
    const parent = await manager.store.read(first.task_id);
    const preview = await manager.previewCardTurn(parent);
    assert.deepEqual(preview.capabilities,[]);
    await set({global:{web_tools:true}});
    await assert.rejects(manager.continueFromCard(target,'stale',preview),/权限已扩大/);
    const broader = await manager.previewCardTurn(parent);
    assert.deepEqual(broader.capabilities,['web_search','web_fetch']);
    await set({global:{web_tools:false}});
    const second = await finish(manager,await manager.continueFromCard(target,'continue',broader));
    assert.equal(second.status,'completed');
    assert.deepEqual(second.capabilities,[]);
    assert.equal(second.session_id,first.session_id);
    const restricted = await finish(manager,await launch({}));
    assert.deepEqual(restricted.capabilities,[]);
    await set({global:{shell:true}});
    const restored = await finish(manager,await manager.continue({task_id:second.task_id,prompt:'keep narrowed tools'}));
    assert.deepEqual(restored.capabilities,[]);
    assert.deepEqual((await finish(manager,await launch({}))).capabilities,['web_search','web_fetch']);
  });
});

test('worker rechecks newly restricted tools before launch and when a reported model changes', async () => {
  await setup(async (manager,root,path) => {
    const config = JSON.parse(await readFile(path,'utf8'));
    const original = manager.modelPolicy.assertAllowed.bind(manager.modelPolicy);
    manager.modelPolicy.assertAllowed = async (...args) => {
      const policy = await original(...args);
      await writeFile(path,JSON.stringify({...config,limits:{global:{web_tools:false}}}));
      return policy;
    };
    const result = await finish(manager,await start(manager,root));
    assert.equal(result.status,'failed');
    assert.match(result.error,/web_tools/);
    await assert.rejects(access(join(root,'child-marker.txt')),{code:'ENOENT'});
    const limited = {...config,limits:{models:{claude:{'claude-opus-5-5':{shell:false}}}}};
    assert.throws(()=>manager.modelPolicy.check(limited,'claude','claude-opus-5-5',{capabilities:['shell']}),/shell/);
  });
});

test('running worker stops if the user withdraws an active tool while preserving history', async () => {
  await setup(async (manager,root,path) => {
    const config = JSON.parse(await readFile(path,'utf8'));
    const launch=await start(manager,root,{prompt:'HANG_FIXTURE POLICY_PID_FIXTURE'});
    const deadline=performance.now()+5000;
    while (true) {
      try { await access(join(root,'policy-provider.pid')); break; } catch {}
      assert.ok(performance.now()<deadline);
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    await writeFile(path,JSON.stringify({...config, limits:{global:{web_tools:false}}}));
    const stopped=await finish(manager,launch);
    assert.equal(stopped.status,'failed');
    assert.match(stopped.error,/web_tools/);
    assert.equal((await manager.store.read(launch.task_id)).prompt,'HANG_FIXTURE POLICY_PID_FIXTURE');
  });
});
