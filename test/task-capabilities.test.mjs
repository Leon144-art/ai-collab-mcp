import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invocation } from '../.test-dist/providers/index.js';
import { resolveCapabilities, turnPermissions, validateTaskCapabilities } from '../.test-dist/task-capabilities.js';
import { Manager } from '../.test-dist/manager.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const settings = { claudeBin: 'claude', codexBin: 'codex' };
const base = { provider: 'claude', cwd: '/tmp', prompt: 'task', access: 'read-only', contextMode: 'clean' };
const value = (run, flag) => run.args[run.args.indexOf(flag) + 1];
test('web capabilities expose only requested tools and preserve read-only access', () => {
  const defaults = invocation(base, settings);
  assert.equal(value(defaults, '--tools'), 'Read,Glob,Grep');
  assert.ok(!defaults.args.includes('--allowedTools'));
  assert.ok(!defaults.args.includes('--settings'));
  const web = invocation({ ...base, capabilities: ['web_search', 'web_fetch'] }, settings);
  assert.equal(value(web, '--tools'), 'Read,Glob,Grep,WebSearch,WebFetch');
  assert.equal(value(web, '--allowedTools'), 'WebSearch,WebFetch');
  assert.equal(value(web, '--permission-mode'), 'dontAsk');
  assert.equal(value(web, '--permission-prompts'), 'none');
  assert.ok(!web.args.includes('--settings'));
  assert.ok(web.args.includes('--restricted'));
  assert.ok(web.args.includes('--safe-mode'));
  assert.equal(value(web, '--mcp-config'), '{"mcpServers":{}}');
});

test('shell requires sandbox without fallback and separately restricts command networking', () => {
  for (const access of ['read-only', 'workspace-write']) {
    const run = invocation({ ...base, access, capabilities: ['shell', 'web_fetch'] }, settings);
    const sandbox = JSON.parse(value(run, '--settings')).sandbox;
    assert.equal(sandbox.enabled, true);
    assert.equal(sandbox.failIfUnavailable, true);
    assert.equal(sandbox.allowUnsandboxedCommands, false);
    assert.equal(sandbox.autoAllowBashIfSandboxed, false);
    assert.deepEqual(sandbox.excludedCommands, []);
    assert.deepEqual(sandbox.network.deniedDomains, ['*']);
    assert.deepEqual(sandbox.network.allowedDomains, []);
    assert.equal(sandbox.network.strictAllowlist, true);
    assert.equal(sandbox.network.allowAllUnixSockets, false);
    assert.equal(sandbox.network.allowLocalBinding, false);
    assert.deepEqual(sandbox.filesystem, access === 'read-only' ? { disabled: false, denyWrite: [base.cwd] } : { disabled: false });
    assert.ok(value(run, '--allowedTools').includes('Bash'));
  }
  const run = invocation({ ...base, capabilities: ['shell'], shellNetworkDomains: ['Registry.NPMJS.org'], modelSnapshot: { claudeSettings: { effortLevel: 'high' } } }, settings);
  const supplied = JSON.parse(value(run, '--settings'));
  assert.equal(supplied.effortLevel, 'high');
  assert.deepEqual(supplied.sandbox.network.allowedDomains, ['registry.npmjs.org']);
  assert.deepEqual(supplied.sandbox.network.deniedDomains, []);
});

test('unsupported capabilities and invalid domain requests fail rather than widening permissions', () => {
  assert.throws(() => invocation({ ...base, provider: 'codex', capabilities: ['web_fetch'] }, settings), /not integrated/);
  assert.throws(() => validateTaskCapabilities('claude', ['web_fetch'], ['example.com']), /requires/);
  assert.throws(() => validateTaskCapabilities('codex', ['shell'], ['example.com']), /requires/);
  for (const domain of ['https://example.com', 'example.com/path', 'a..b', 'example.com:0', 'example.com:65536', 'x\nBash',
    '*', '*:443', '-example.org', 'one.-two.org', 'a'.repeat(64) + '.org']) {
    assert.throws(() => validateTaskCapabilities('claude', ['shell'], [domain]), /Invalid shell network/);
  }
  assert.deepEqual(validateTaskCapabilities('claude', ['shell', 'shell'], ['*.Example.com:443', '*.example.com:443']).shellNetworkDomains, ['*.example.com:443']);
});

test('Codex disables search when omitted from the saved tools and retains sandbox when enabled', () => {
  const initial = invocation({ ...base, provider: 'codex' }, settings);
  assert.ok(!initial.args.includes('--search'));
  assert.ok(initial.args.includes('web_search="disabled"'));
  const run = invocation({ ...base, provider: 'codex', capabilities: ['web_search', 'shell'], resumeSessionId: 'existing' }, settings);
  assert.ok(run.args.indexOf('--search') < run.args.indexOf('exec'));
  assert.equal(value(run, '--sandbox'), 'read-only');
  assert.ok(run.args.includes('resume'));
  assert.ok(run.args.includes('--ignore-user-config'));
});

test('continuation inherits or replaces capability snapshots and rejects invalid changes before reservation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'collab-capabilities-'));
  const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
  const m = new Manager({ stateDir: join(root, 'state'), modelPolicyPath: await fixturePolicy(root), maxConcurrent: 2, claudeBin: fixture, codexBin: fixture });
  m.approvePermissions = async () => {};
  const finish = async task => {
    for (let i = 0; i < 30; i++) {
      const stopped = await m.get(task.task_id, undefined, undefined, 1);
      if (!['starting', 'running'].includes(stopped.status)) { assert.equal(stopped.status, 'completed'); return stopped; }
    }
    throw new Error('Fixture did not finish');
  };
  try {
    await assert.rejects(m.start({ provider: 'codex', model: 'fixture-model', cwd: root, prompt: 'never run', capabilities: ['web_fetch'] }), /not integrated/);
    assert.equal((await m.get()).tasks.length, 0);
    const first = await finish(await m.start({ provider: 'claude', cwd: root, prompt: 'ECHO_ARGS_FIXTURE', model: 'fixture-model', inherit_model_config: false, capabilities: ['shell', 'web_search'], shell_network_domains: ['example.com'] }));
    const next = await finish(await m.continue({ task_id: first.task_id, prompt: 'ECHO_ARGS_FIXTURE' }));
    assert.deepEqual(next.capabilities, ['shell', 'web_search']);
    assert.deepEqual(next.shell_network_domains, ['example.com']);
    await assert.rejects(m.continue({ task_id: next.task_id, prompt: 'never run', capabilities: [], shell_network_domains: ['example.com'] }), /requires/);
    assert.equal((await m.get()).tasks.length, 2);
    assert.equal((await m.get(next.task_id)).continued_by, undefined);
    const removed = await finish(await m.continue({ task_id: next.task_id, prompt: 'ECHO_ARGS_FIXTURE', capabilities: ['web_fetch'] }));
    assert.deepEqual(removed.capabilities, ['web_fetch']);
    assert.deepEqual(removed.shell_network_domains, []);
    const args = JSON.parse(removed.result).args;
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,WebFetch');
    assert.ok(!args.includes('--settings'));
    const none = await finish(await m.continue({ task_id: removed.task_id, prompt: 'ECHO_ARGS_FIXTURE', capabilities: [] }));
    assert.equal(JSON.parse(none.result).args.includes('--allowedTools'), false);
  } finally {
    for (const task of (await m.get()).tasks) if (['starting', 'running'].includes(task.status)) await m.cancel(task.task_id);
    await rm(root, { recursive: true, force: true });
  }
});


test('web defaults only apply to new tasks and never change the recipient message', () => {
  const defaults={claude:['web_search','web_fetch'],codex:['web_search'],antigravity:['web_fetch']};
  for(const [provider,expected] of Object.entries(defaults)){
    assert.deepEqual(resolveCapabilities(provider),expected);
    assert.deepEqual(resolveCapabilities(provider,[]),[]);
    assert.deepEqual(resolveCapabilities(provider,undefined,undefined,[]),[]);
    assert.deepEqual(resolveCapabilities(provider,undefined,false,expected),[]);
    assert.deepEqual(resolveCapabilities(provider,undefined,true,[]),expected);
    const invoke = web=>invocation({...base,provider,capabilities:resolveCapabilities(provider,undefined,web)},
      {...settings, antigravityBin:'agy'});
    assert.equal(invoke(true).input,invoke(false).input);
    assert.deepEqual(invoke(undefined).args,invoke(true).args);
  }
  assert.deepEqual(resolveCapabilities('claude',undefined,false,['shell','web_fetch']),['shell']);
  assert.deepEqual(resolveCapabilities('claude',undefined,true,['shell']),['shell','web_search','web_fetch']);
  assert.throws(()=>resolveCapabilities('claude',['web_search'],false),/Choose web/);
  assert.throws(()=>validateTaskCapabilities('claude',['shell'],['example.com'],false),/conflicts/);
  assert.deepEqual(validateTaskCapabilities('antigravity',resolveCapabilities('antigravity',['shell'],true)).capabilities,['shell','web_fetch']);
});

test('CLI restores web defaults after an override and respects lasting restrictions', async () => {
  const root=await mkdtemp(join(tmpdir(),'collab-web-'));
  const fixture=fileURLToPath(new URL('./fixtures/fake-provider.mjs',import.meta.url));
  const m=new Manager({stateDir:join(root,'state'),modelPolicyPath:await fixturePolicy(root),
    maxConcurrent:3,codexBin:fixture,claudeBin:fixture,antigravityBin:fixture});
  m.approvePermissions = async () => {};
  const prompt='ECHO_ARGS_FIXTURE';
  const finish=async task=>{
    const report=await m.get(task.task_id,undefined,undefined,0,true,undefined,undefined,{untilDone:true});
    assert.equal(report.status,'completed',report.error);
    return {id:report.task_id,args:JSON.parse(report.result).args,tools:report.capabilities};
  };
  try {
    for(const provider of ['antigravity','claude','codex']){
      const start={provider,prompt,cwd:root,model:'fixture-model',inherit_model_config:false};
      if(provider==='antigravity')start.approval_mode='deny'; // Inspect the headless --settings argument.
      const on=await finish(await m.start(start));
      const off=await finish(await m.continue({task_id:on.id,prompt,web:false}));
      const restored=await finish(await m.continue({task_id:off.id,prompt}));
      const restricted=await finish(await m.continue({task_id:restored.id,prompt,capabilities:[]}));
      const once=await finish(await m.continue({task_id:restricted.id,prompt,web:true}));
      const restrictedAgain=await finish(await m.continue({task_id:once.id,prompt}));
      for(const [record,enabled] of [[on,true],[off,false],[restored,true],[restricted,false],[once,true],[restrictedAgain,false]]){
        assert.deepEqual(record.tools,enabled?resolveCapabilities(provider):[]);
        const args=record.args;
        if(provider==='antigravity'){
          const {permissions}=JSON.parse(args[args.indexOf('--settings')+1]);
          assert.ok(permissions.deny.includes('command(*)'));
          assert.ok(permissions.deny.includes('write_file(*)'));
          assert.equal(permissions.deny.includes('read_url(*)'),!enabled);
          assert.equal(permissions.allow?.includes('read_url(*)')??false,enabled);
        }else if(provider==='codex'){
          assert.equal(args.includes('--search'),enabled);
          assert.equal(args.includes('web_search="disabled"'),!enabled);
        }else{
          assert.equal(args[args.indexOf('--tools')+1],enabled?'Read,Glob,Grep,WebSearch,WebFetch':'Read,Glob,Grep');
        }
      }
    }
  }finally{await rm(root,{recursive:true,force:true})}
});


test('initial and repeated overrides preserve the exact session tools without re-reading history',()=>{
  const first=turnPermissions('antigravity',{web:false});
  assert.deepEqual(first.capabilities,[]);
  const second=turnPermissions('antigravity',{web:false},first);
  assert.deepEqual(second.capabilities,[]);
  assert.deepEqual(turnPermissions('antigravity',{},second).capabilities,['web_fetch']);
  const base=turnPermissions('claude',{capabilities:['web_search','shell'],shell_network_domains:['docs.example']});
  const offline=turnPermissions('claude',{web:false},base);
  assert.deepEqual(offline.capabilities,['shell']);
  assert.deepEqual(offline.shellNetworkDomains,[]);
  assert.deepEqual(turnPermissions('claude',{},offline),base);
  const extended=turnPermissions('claude',{web:true},offline);
  assert.ok(extended.capabilities.includes('web_fetch'));
  assert.deepEqual(turnPermissions('claude',{},extended),base);
  assert.deepEqual(turnPermissions('claude',{capabilities:[]},offline),{capabilities:[],shellNetworkDomains:[]});
  assert.deepEqual(turnPermissions('claude',{},{}).capabilities,[]);
});
