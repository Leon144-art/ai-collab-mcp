import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Manager } from '../.test-dist/manager.js';
import { InlineCards } from '../.test-dist/inline.js';
import { readTargets, verifyTargets } from '../.test-dist/local-dialog.js';
import { permissionSchema } from '../.test-dist/permissions.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'approval fixture ')));
  const path = await fixturePolicy(root);
  const agent = resolve('test/fixtures/fake-provider.mjs');
  const m = new Manager({ stateDir: join(root,'state'), conversationsDir: join(root,'history'), modelPolicyPath:path,
    antigravityBin: agent, claudeBin:agent, codexBin:agent, maxConcurrent: 2 });
  m.approvePermissions = async () => assert.fail('unexpected expansion');
  const finish = async id => m.get(id,undefined,undefined,0,true,undefined,undefined,{untilDone:true});
  t.after(async () => {
    for (const entry of (await m.get()).tasks) if (['starting','running'].includes(entry.status)) {
      await m.cancel(entry.task_id); await finish(entry.task_id);
    }
    await rm(root,{recursive:true,force:true});
  });
  const args = {provider:'antigravity',model:'fixture-model',prompt:'ECHO_ARGS_FIXTURE',cwd:root,inherit_model_config:false};
  return {m,root,path,finish,args};
}
function settings(task) {
  assert.equal(task.status,'completed',task.error);
  const {args} = JSON.parse(task.result);
  return JSON.parse(args[args.indexOf('--settings')+1]);
}

test('agy grants only specified targets after local confirmation and forgets them on continuation',async t=>{
  const {m,root,path,finish,args} = await setup(t);
  const request = {...args, read_paths:[path,root]};
  await assert.rejects(m.start({...request,approved:true}),/approved/);
  await assert.rejects(m.start({...args,approval_mode:'review'}),/unavailable/);
  await assert.rejects(m.start({...request,provider:'claude'}),/requires Antigravity/);
  let asks = 0;
  m.approvePermissions = async (identity,extra,next)=>{
    asks++;
    assert.equal(identity.provider,'antigravity');
    assert.deepEqual(next.readPaths,[{path,directory:false},{path:root,directory:true}]);
    await m.store.locked(async()=>{}); // approval never owns the launch lock
    if(asks===1)throw Error('operator declined');
  };
  await assert.rejects(m.start(request),/declined/);
  assert.equal((await m.get()).tasks.length,0);
  const first = await finish((await m.start(request)).task_id);
  const cfg = settings(first);
  assert.deepEqual(cfg.permissions.allow,[`read_file(${path})`,`read_file(${root})`,'read_url(*)']);
  for(const action of ['write_file(*)','command(*)','mcp(*)'])assert.ok(cfg.permissions.deny.includes(action));
  assert.equal(cfg.allowNonWorkspaceAccess,false);
  const next = await finish((await m.continue({task_id:first.task_id,prompt:args.prompt})).task_id);
  assert.equal(first.session_id,next.session_id);
  assert.deepEqual(settings(next).permissions.allow,['read_url(*)']);
  assert.equal(asks,2);
});

test('live card can request a turn but cannot approve it, retry a failed delivery, or attach options to steer',async t=>{
  const {m,root,path,finish,args}=await setup(t);
  const first=await finish((await m.start({...args, prompt:'INCOMPLETE_TURN_FIXTURE'})).task_id);
  assert.equal(first.status,'failed');
  const cards=new InlineCards(m);
  await cards.attach('k',first.task_id,true);
  const call=(action,fields={})=>cards.handle({key:'k',task:first.task_id,action,...fields},new AbortController().signal);
  const state=await call('sync');
  assert.equal(state.canSend,true);
  const fields={prompt:args.prompt,permissions:{access:'workspace-write',permission_scope:'turn',read_paths:[path]}};
  for(const mode of [{silent:true},{steer:true}])await assert.rejects(call('send',{...fields,...mode}),/new recipient turn/);
  let asks=0;
  m.approvePermissions=async (target,extra,launch,scope)=>{
    assert.equal(target.cwd,root);
    assert.ok(extra.includes('workspace-write'));
    assert.equal(scope,'turn');
    if(++asks===1)throw Error('declined');
  };
  await assert.rejects(call('send',fields),/declined/);
  assert.equal((await m.store.read(first.task_id)).continuedBy,undefined);
  await call('send',fields);
  const second=await finish((await m.store.read(first.task_id)).continuedBy);
  assert.equal(second.access,'workspace-write');
  assert.ok(settings(second).permissions.allow.includes(`read_file(${path})`));
  const third=await finish((await m.continue({task_id:second.task_id,prompt:args.prompt})).task_id);
  assert.equal(third.access,'read-only');
  assert.deepEqual(settings(third).permissions.allow,['read_url(*)']);
  assert.equal(asks,2);
});

test('external ceiling wins before and after approval, with no automatic retry',async t=>{
  const {m,args,finish,path}=await setup(t);
  const first=await finish((await m.start(args)).task_id);
  const cfg=JSON.parse(await readFile(path,'utf8'));
  let asks=0;
  m.approvePermissions=async ()=>{
    asks++;
    await writeFile(path,JSON.stringify({...cfg,limits:{global:{workspace_write:false}}}));
  };
  const input={task_id:first.task_id,prompt:'test',access:'workspace-write'};
  await assert.rejects(m.continue(input),/workspace_write/);
  await assert.rejects(m.continue(input),/workspace_write/);
  assert.equal(asks,1);
  assert.equal((await m.get()).tasks.length,1);
});

test('read path grants are literal, bounded and rechecked before spawn',async t=>{
  const {root,path}=await setup(t);
  const unsafe=join(root,'file(*)');
  await writeFile(unsafe,'');
  for(const name of ['relative','/',unsafe,join(root,'missing')])await assert.rejects(readTargets([name]));
  const safe=join(root,'notes.txt');
  await writeFile(safe,'ok');
  const verified=await readTargets([safe]);
  await rm(safe);await symlink(path,safe);
  await assert.rejects(verifyTargets(verified),/changed/);
  assert.equal(permissionSchema.safeParse({approved:true}).success,false);
});

test('cancelled permission requests do not reserve the target or trigger model work',async t=>{
  const {m,args,finish}=await setup(t);
  const abort = new AbortController();
  const first = await finish((await m.start(args)).task_id);
  m.approvePermissions = async () => abort.abort();
  await assert.rejects(m.continue({task_id:first.task_id,prompt:'edit',access:'workspace-write'},undefined,abort.signal),{name:'AbortError'});
  assert.equal((await m.store.read(first.task_id)).continuedBy,undefined);
  assert.equal((await m.get()).tasks.length,1);
});
