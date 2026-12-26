import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Manager } from '../.test-dist/manager.js';
import { InlineCards } from '../.test-dist/inline.js';
import { sidebar, sidebarTitle } from '../.test-dist/providers/codex-sidebar.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

async function setup(t, behavior='', overrides={}) {
  const cwd=await mkdtemp(join(tmpdir(),'collab-app-test-'));
  const policy=await fixturePolicy(cwd);
  const manager=new Manager({ stateDir:join(cwd,'state'),conversationsDir:join(cwd,'records'),modelPolicyPath:policy,
    codexBin:resolve('test/fixtures/fake-provider.mjs'),maxConcurrent:2 });
  manager.approvePermissions = async () => {};
  const finish = id=>manager.get(id,undefined,undefined,0,undefined,undefined,undefined,{untilDone:true});
  t.after(async()=>{
    for (const task of (await manager.get()).tasks) if (['starting','running'].includes(task.status)) {
      await manager.cancel(task.task_id); await finish(task.task_id);
    }
    await rm(cwd,{recursive:true,force:true});
  });
  await writeFile(join(cwd,'control-behavior'),behavior);
  const {task_id:id}=await manager.start({cwd,provider:'codex',model:'fixture-model',prompt:'核对列表\n不要用第二行命名',
    context_mode:'native',timeout_seconds:8,initiator_model:'gemini-4-hydrogen',inherit_model_config:false,...overrides},'inline');
  const trace=async()=> (await readFile(join(cwd,'turn-trace.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const cards=new InlineCards(manager);
  const signal=new AbortController().signal;
  async function attach(input) {
    const key=randomUUID();
    await cards.attach(key,id,input);
    return (action,opts={})=>cards.handle({task:id,key,action,...opts},signal);
  }
  const target={conversationId:id,taskId:id,round:1};
  async function live(){
    const send=await attach(true);
    let state=await send('sync');
    while (!state.canSteer){
      assert.ok(['starting','running'].includes(state.status),JSON.stringify(state));
      const update=await send('sync',{revision:state.revision});
      if (!update.unchanged) state=update;
    }
    assert.equal(state.text,'streaming');
    assert.equal(state.steerKey,undefined);
    return send;
  }
  return {manager,id,target,finish,attach,live,trace,policy};
}

test('native Codex names and moves once, resumes the same thread without retrieving history or rewriting metadata',async t=>{
  const {manager,id,finish,trace}=await setup(t,'create',{web:false});
  const first=await finish(id);
  assert.equal(first.status,'completed',first.error);
  assert.equal(first.transport,'app-server');
  assert.equal(first.sidebar.title,'核对列表 · Gemini 4 Hydrogen → fixture-model');
  assert.equal(first.sidebar.grouped,true);
  assert.equal(first.usage_reports[0].cache_read_input_tokens,20);
  const next=await finish((await manager.continue({task_id:id,prompt:'继续'})).task_id);
  assert.equal(next.session_id,first.session_id);
  assert.equal(next.result,'fixture:继续');
  const lines=await trace(),by=method=>lines.filter(row=>row.method===method).map(row=>row.params);
  assert.deepEqual(by('thread/section/move'),[{threadId:first.session_id,sectionId:'new'}]);
  assert.equal(by('thread/name/set').length,1);
  assert.equal(by('threadSection/create').length,1);
  assert.equal(by('thread/resume')[0].excludeTurns,true);
  for (const request of [...by('thread/start'),...by('thread/resume')]) {
    assert.equal(request.approvalPolicy,'on-request');
    assert.equal(request.approvalsReviewer,'user');
  }
  assert.equal(by('thread/start')[0].config.web_search,'disabled');
  assert.equal(by('thread/resume')[0].config.web_search,'live');
  assert.match(by('turn/start')[0].input[0].text,/Sender: initiating AI \("gemini-4-hydrogen"\)/);
  assert.equal(by('turn/start').length,2);
});

test('title keeps an explicit name and does not guess an unknown sender or leak context',()=>{
  assert.equal(sidebarTitle({prompt:'ok',context:'secret',model:'test'}),'ok');
  assert.equal(sidebarTitle({sessionName:'用户的名字',prompt:'a',initiatorModel:'A',model:'B'}),'用户的名字');
  assert.ok(!sidebarTitle({prompt:'api_key=private'}).includes('private'));
  const s=sidebarTitle({prompt:'长'.repeat(41)+'🌐',model:'b',initiatorModel:'a'});
  assert.ok(s.isWellFormed() && s.endsWith('… · a → b'));
});

test('card steers the running turn once and keeps the accepted input and tools in history',async t=>{
  const {manager,finish,live,trace,attach,id}=await setup(t,'hold');
  const previews=t.mock.method(manager,'previewCardTurn');
  const send=await live();
  await send('sync',{revision:'stale'});
  const readonly=await attach(false);
  assert.equal((await readonly('sync')).canSend,false);
  assert.equal(previews.mock.callCount(),1); // Only the first writable snapshot needs a preview.
  const data={steer:true,prompt:'按新要求执行'};
  await assert.rejects(readonly('send',data));
  await assert.rejects(send('send',{...data,silent:true}));
  assert.match((await send('send',data)).note,/已受理/);
  const first=await finish(id),task=await manager.store.read(id);
  assert.equal(first.status,'completed',first.error);
  assert.equal(first.result,'steered');
  assert.equal(task.trace.tools[0].output,'fixture');
  assert.equal(task.steerKey,undefined);
  assert.equal(task.continuedBy,undefined);
  assert.equal((await send('sync')).interjections[0].prompt,data.prompt);
  assert.match(await readFile(manager.store.records.path(task),'utf8'),/同轮插话 · 协作卡片/);
  await assert.rejects(send('send',data),/未启动新轮/);
  const lines=await trace();
  const steer=lines.filter(row=>row.method==='turn/steer');
  assert.equal(steer.length,1);
  assert.equal(steer[0].params.threadId,task.sessionId);
  assert.ok(steer[0].params.expectedTurnId);
  assert.match(steer[0].params.input[0].text,/user via collaboration card/);
  assert.equal(lines.filter(r=>r.method==='turn\/start').length,1);
  assert.equal(lines.some(r=>r.method==='threadSection/create'),false);
});

test('operator control, turn identity and live model policy also gate same-turn input',async t=>{
  const {manager,live,target,trace,id,policy}=await setup(t,'hold');
  const send=await live();
  await assert.rejects(manager.steer({...target,round:2},'wrong','user'));
  await manager.store.setControl(id,'take');
  await assert.rejects(send('send',{steer:true,prompt:'blocked'}),/接管/);
  await writeFile(policy,'{"version":1,"enabled":false,"models":{}}');
  await assert.rejects(manager.steer(target,'blocked','user'),/disabled/);
  assert.equal((await trace()).some(row=>row.method==='turn/steer'),false);
  await manager.store.setControl(id,'release');
});

test('wrong steer acknowledgement does not create a receipt or start another turn',async t=>{
  const {manager,live,target,finish,id}=await setup(t,'hold-reject');
  await live();
  await assert.rejects(manager.steer(target,'change','user'),/未确认/);
  await finish(id);
  const done=await manager.store.read(id);
  assert.equal(done.continuedBy,undefined);
  assert.equal(done.interjections,undefined);
});

for(const behavior of ['deny-model','bad-sandbox'])test('no turn or sidebar changes on '+behavior,async t=>{
  const {id,finish,trace}=await setup(t,behavior);
  assert.equal((await finish(id)).status,'failed');
  assert.deepEqual((await trace()).map(row=>row.method),['initialize','initialized','thread/start']);
});

test('missing sidebar support does not replay or cancel the model task',async t=>{
  const {id,finish,trace}=await setup(t,'unsupported');
  const task=await finish(id);
  assert.equal(task.status,'completed');
  assert.equal(task.sidebar.grouped,false);
  assert.equal((await trace()).filter(row=>row.method==='turn/start').length,1);
});

test('parallel first launches create one section, and ambiguous names leave existing groups alone',async t=>{
  const state=await mkdtemp(join(tmpdir(),'collab-sections-'));
  t.after(()=>rm(state,{recursive:true,force:true}));
  const groups=[],moves=[];
  async function attach(threadId){
    const task={prompt:'verify'};
    const job=sidebar(task,threadId,'model',state);
    await job.apply(line=>{
      const {method,id,params}=JSON.parse(line);
      let result={};
      if(method==='threadSection/list')result.data=groups.slice();
      if(method==='threadSection/create'){
        result.section={id:randomUUID(),name:params.name};
        groups.push(result.section);
      }
      if(method==='thread/section/move')moves.push(params);
      job.accept(id,result);
    });
    return task.sidebar;
  }
  const outcomes=await Promise.all([attach('one'),attach('two')]);
  assert.ok(outcomes.every(s=>s.grouped));
  assert.equal(groups.length,1);
  assert.equal(moves.length,2);
  assert.ok(moves.every(m=>m.sectionId===groups[0].id));
  groups.push({name:'协作',id:'duplicate'});
  assert.equal((await attach('three')).grouped,false);
  assert.equal(moves.length,2);
});

test('the operator can steer while holding control, with a separate sender label',async t=>{
  const {manager,id,finish,target,live,trace}=await setup(t,'hold');
  await live();
  await manager.store.setControl(id,'take');
  try {
    await manager.steer(target,'只看第一列','user');
    assert.equal((await finish(id)).status,'completed');
    assert.equal((await manager.store.read(id)).interjections[0].source,'user');
    const steer=(await trace()).find(msg=>msg.method==='turn/steer');
    assert.match(steer.params.input[0].text,/Sender: user \(direct\)/);
  } finally { await manager.store.setControl(id,'release'); }
});
