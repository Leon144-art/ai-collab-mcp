import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { failureLabel } from '../.test-dist/view-data.js';
import { Harness } from '../.test-dist/harness.js';
import { Manager } from '../.test-dist/manager.js';
import { InlineCards } from '../.test-dist/inline.js';
import { readTargets, verifyTargets } from '../.test-dist/local-dialog.js';
import { launchPermissions, expansion, permissionSchema, permissionMessage } from '../.test-dist/permissions.js';
import { invocation } from '../.test-dist/providers/index.js';
import { createReviewDriver } from '../.test-dist/providers/claude-review.js';
import { createAppDriver } from '../.test-dist/providers/codex-app.js';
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

test('session grants survive temporary restrictions, explicit widening prompts once, policy defaults are transport scoped',()=>{
  const launch=(options,parent,provider='claude')=>launchPermissions(provider,options,parent,undefined,false,'review');
  const identity={provider:'claude',contextMode:'clean'};
  const start=launch({capabilities:['shell'],shell_network_domains:['example.com'],access:'workspace-write'});
  assert.deepEqual(expansion(identity,start),['workspace-write','shell','shell → example.com']);
  assert.equal(start.approvalMode,'review');
  const off=launch({access:'read-only',permission_scope:'turn',capabilities:[],approval_mode:'deny'},start);
  assert.equal(expansion(identity,off,start),undefined);
  const next=launch({},off);
  assert.deepEqual(next,start);
  assert.equal(expansion(identity,next,off),undefined);
  assert.equal(launch({},undefined,'codex').approvalMode,undefined);
  assert.throws(()=>launch({approval_mode:'review'},undefined,'codex'),/unavailable/);
  const changed=launch({web:true},start);
  assert.deepEqual(expansion(identity,changed,start),['web_search','web_fetch']);
  assert.deepEqual(launch({},changed),start);
  const description=permissionMessage(['web_search','shell','native_context'], changed);
  assert.match(description,/本轮 · web_search/);
  assert.match(description,/会话 · shell/);
  assert.match(permissionMessage(['native_context','workspace-write'],changed,'turn'),/会话 · 原生上下文.*\n本轮 · 允许工作区写入/);
});

test('Claude stdio approval keeps restrictions and grants only this tool input, no session rules',async()=>{
  const task={provider:'claude',cwd:'/tmp',approvalMode:'review',access:'workspace-write',contextMode:'clean',prompt:'example'};
  const cli=invocation(task,{claudeBin:'claude'});
  for(const arg of ['--safe-mode','--restricted','--permission-prompt-tool','stdio'])assert.ok(cli.args.includes(arg));
  let ask=0;
  const driver=createReviewDriver(task,cli,async()=>++ask===1);
  const send=obj=>driver.handle(JSON.stringify(obj));
  assert.equal(JSON.parse(driver.invocation.input).message.content,cli.input);
  send({type:'system',subtype:'init',session_id:'local'});
  const input={file_path:'/tmp/test.txt',content:'local'};
  const request={type:'control_request',request_id:'id',request:{subtype:'can_use_tool',tool_name:'Write',input,permission_suggestions:[{type:'setMode'}]}};
  const response=async event=>JSON.parse(event.send??await event.prepare()).response.response;
  assert.deepEqual(await response(send(request)),{behavior:'allow',updatedInput:input});
  assert.equal((await response(send({...request,request_id:'new'}))).behavior,'deny');
  request.request.tool_name='Bash';
  assert.equal((await response(send(request))).behavior,'deny');
  assert.equal(ask,2);
  assert.equal(send({type:'result',result:'ok'}).finish,true);
});

test('Codex routes scoped current-turn reads only, aborts stale prompts and refuses wider requests',async t=>{
  const {root,path}=await setup(t);
  const task={provider:'codex',appServer:true,approvalMode:'review',access:'read-only',contextMode:'native',
    sessionPolicy:'resumable',cwd:root,model:'fixture-model',resumeSessionId:'thread',prompt:'example'};
  const cli=invocation(task,{codexBin:'codex'});
  assert.ok(cli.args.includes('on-request'));
  let asks=0;
  const driver=createAppDriver(task,cli,root,async()=>{asks++;return true});
  const send=obj=>driver.handle(JSON.stringify(obj));
  const open=JSON.parse(send({id:'init',result:{}}).send.trim().split('\n')[1]).params;
  assert.equal(open.approvalPolicy,'on-request');
  assert.equal(open.approvalsReviewer,'user');
  assert.equal(open.config['features.request_permissions_tool'],true);
  send({id:'open',result:{thread:{id:'thread'},model:task.model,sandbox:{type:'readOnly'},approvalPolicy:'on-request',approvalsReviewer:'user'}});
  assert.ok(send({id:'start',result:{turn:{id:'turn'}}}).ready);
  const request={id:10,method:'item/permissions/requestApproval',params:{threadId:'thread',turnId:'turn',itemId:'item',cwd:root,environmentId:'local'}};
  const read={fileSystem:{entries:[{access:'read',path:{type:'path',path}}]}};
  const handle=permissions=>send({...request,params:{...request.params,permissions}});
  const ok=await handle({network:null,fileSystem:{read:[path],write:null,...read.fileSystem}}).prepare();
  assert.deepEqual(JSON.parse(ok),{id:10,result:{scope:'turn',permissions:read}});
  assert.ok(JSON.parse(send({...request,params:{...request.params,turnId:'other'}}).send).error);
  for(const permissions of [{network:{enabled:true}},{fileSystem:{read:[root],...read.fileSystem}},{fileSystem:{write:[path]}},{fileSystem:{read:['/']}}]){
    const event=handle(permissions);
    assert.deepEqual(JSON.parse(event.send??await event.prepare()).result.permissions,{});
  }
  assert.equal(JSON.parse(send({...request,method:'item/commandExecution/requestApproval'}).send).result.decision,'decline');
  const wait=handle(read);
  driver.close();
  assert.equal(await wait.prepare(),'');
  assert.equal(asks,1);
});

test('optional approval defaults affect supported new sessions only, with a safe explicit override',async t=>{
  const {m,args,path}=await setup(t);
  const cfg=JSON.parse(await readFile(path,'utf8'));
  const save=approval_defaults=>writeFile(path,JSON.stringify({...cfg,approval_defaults}));
  await save({claude:'review',codex:'review'});
  // Capture just the launch parameters. No CLI or operating-system dialog.
  m.launch=async task=>task;
  assert.equal((await m.start({...args,provider:'claude'})).approval_mode,'review');
  assert.equal((await m.start({...args,provider:'claude',approval_mode:'deny'})).approval_mode,undefined);
  assert.equal((await m.start({...args,provider:'codex'})).approval_mode,undefined);
  assert.equal((await m.start(args)).approval_mode,undefined);
  await save({claude:'auto'});
  await assert.rejects(m.start(args),/invalid/);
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

test('agy path guidance and structured errors distinguish guessing from denial without changing access', async t=>{
  const {args,root,path,m}=await setup(t);
  const base={...args,captureDetails:true,access:'read-only',capabilities:[],contextMode:'clean'};
  const task={...base,readPaths:[{path:root,directory:true},{path,directory:false}]};
  const cli=invocation(task,m.settings);
  assert.ok(cli.envelope.injection.includes(path));
  assert.match(cli.envelope.injection,/instead of guessing/);
  assert.ok(!invocation(base,m.settings).envelope.injection.includes(path));
  assert.ok(!invocation({...task,capabilities:['shell']},m.settings).envelope.injection.includes('Shell is off'));
  assert.ok(JSON.parse(cli.args.at(-1)).permissions.deny.includes('command(*)'));
  const h=new Harness(task,cli);
  const error=message=>JSON.stringify({type:'TOOL_ERROR',message});
  for(const [message,reason] of [['file does not exist','路径不存在'],['path is a directory, expected file','目标是目录'],
    ['permission check failed for unsandboxed '+'x'.repeat(520),'权限被拒'],['other',undefined]]){
    h.record([{id:message.slice(0,10),name:'view_file',status:'failed',output:error(message)}],5);
    const saved=task.trace.tools.at(-1);
    if(saved.output.length>=512)delete saved.output; // offloaded into tools.bin
    assert.equal(failureLabel(saved),reason);
  }
  assert.equal(failureLabel({status:'completed',output:error('file does not exist')}),undefined);
  assert.equal(failureLabel({status:'failed',output:'file does not exist'}),undefined);
});
