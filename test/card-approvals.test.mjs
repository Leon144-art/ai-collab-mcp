import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CardApprovals } from '../.test-dist/card-approvals.js';
import { permissionSandbox } from './fixtures/permission-sandbox.mjs';

async function fixture(t, name = 'codex-mcp-client', extensions) {
  const {root:cwd,path:policy,state,args,env,cleanup}=await permissionSandbox();
  const client = new Client({name, version:'1'}, {capabilities:{extensions}});
  t.after(async()=>{try { await client.close(); } finally { await cleanup(); }});
  const review = join(cwd,'review.mjs');
  await writeFile(review, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const emit = x => console.log(JSON.stringify(x));
for await (const line of createInterface({input:process.stdin})) {
  const event=JSON.parse(line);
  if(event.type==='user') {
    emit({type:'system',subtype:'init',session_id:'fixture-session'});
    emit({type:'control_request',request_id:'one',request:{subtype:'can_use_tool',tool_name:'Read',input:{file_path:'example.txt'}}});
  } else {
    emit({type:'result',subtype:'success',is_error:false,session_id:'fixture-session',result:event.response.response.behavior});
    process.exit(0);
  }
}
`, {mode:0o700});
  await client.connect(new StdioClientTransport({ command:process.execPath,args:[resolve('.test-dist/server.js')],
    env:{...env,AI_COLLAB_CLAUDE_BIN:review} }));
  const call = (name,args)=>client.callTool({name,arguments:args},undefined,{timeout:8000});
  const ok = async (name,args)=>{
    const response = await call(name,args);
    assert.ok(!response.isError,response.content[0]?.text);
    return JSON.parse(response.content[0].text);
  };
  const show = async (id,allow_input=true)=>{
    const card = (await call('show_collaboration',{task_id:id,allow_input}))._meta?.card;
    assert.ok(card);
    return {key:card.key,task:card.task};
  };
  const start = {...args,view:'inline'};
  return {call,ok,show,start,policy,state};
}

test('preflight reserves no worker, credentials are card-only and single-use across live cards',async t=>{
  const {call,ok,show,start,policy,state}=await fixture(t);
  const request = {...start,approval_mode:'deny',read_paths:[policy],wait_until_done:true};
  const pending = await ok('start_task',request);
  assert.equal(pending.status,'awaiting_approval');
  const id=pending.task_id;
  assert.equal((await ok('get_task',{task_id:id,wait_seconds:0})).status,pending.status);
  assert.ok(!(await readdir(state).catch(()=>[])).includes(id));
  const a=await show(id),b=await show(id),readOnly=await show(id,false);
  const sync = card=>call('inline_event',{...card,action:'sync'});
  assert.equal((await sync(readOnly))._meta?.approval,undefined);
  const result=await sync(a);
  const {token,paths}=result._meta.approval;
  assert.equal(result._meta.approval.warning,undefined);
  const other=(await sync(b))._meta.approval.token;
  assert.notEqual(token,other);
  assert.deepEqual(paths,[{path:policy,directory:false}]);
  assert.ok(!JSON.stringify([result.content,pending]).includes(token));
  assert.ok(!JSON.stringify(result.content).includes(policy));
  for(const invalid of [{...a,token:randomUUID()},{...b,token},{...readOnly,token},{...a,task:randomUUID(),token}])
    assert.equal((await call('inline_message',{...invalid,action:'allow'})).isError,true);
  const answer=ok('get_task',{task_id:id});
  await ok('inline_message',{...a,action:'allow',token});
  assert.ok((await call('inline_message',{...b,action:'allow',token:other})).isError);
  const completed=await answer;
  assert.equal(completed.status,'completed',completed.error);
  assert.ok(!(await readFile(join(state,id,'task.json'),'utf8')).includes(token));
  const turn=JSON.parse((await sync(a)).content[0].text);
  assert.equal(turn.id,id);
  const waiting=call('inline_event',{...a,action:'sync',revision:turn.revision});
  const next=await ok('continue_task',{task_id:id,prompt:'review',access:'workspace-write'});
  assert.equal(next.status,'awaiting_approval');
  const update=await waiting;
  assert.match(update._meta.approval.text,/Workspace writes/);
  assert.equal(update._meta.approval.warning.items[0].icon,'files');
  assert.equal((await show(next.task_id)).task,id);
  await ok('inline_message',{...a,action:'deny',token:update._meta.approval.token});
  assert.equal((await ok('get_task',{task_id:next.task_id})).status,'cancelled');
  assert.ok(!(await readdir(state)).includes(next.task_id));
  assert.equal((await ok('get_task',{task_id:id,details:true})).continued_by,undefined);
  await sync(a);
  await ok('inline_message',{...a,action:'send',prompt:'hello',permissions:{read_paths:[policy]}});
  const another=(await sync(a))._meta.approval;
  await writeFile(policy,'{"enabled":false,"version":1,"models":{}}');
  const changed=await ok('inline_message',{...a,action:'allow',token:another.token});
  assert.ok(changed.error);
  assert.equal((await ok('get_task',{task_id:id,details:true})).continued_by,undefined);
});

test('unmounted approvals time out, never launch late and support cancellation',async()=>{
  const broker=new CardApprovals(true,25);
  const signal=new AbortController().signal;
  let launches=0;
  for(const cancel of [false,true]){
    const id=randomUUID(), target={id,root:id,anchor:id};
    broker.offer(target,{text:'once'},async()=>{launches++});
    if(cancel)await broker.cancel(id);
    assert.equal((await broker.status(id,1,signal)).status,'cancelled');
    assert.equal(broker.metadata(id,id,'k'),undefined);
    await assert.rejects(broker.decide(id,id,'k','token',true));
  }
  assert.equal(launches,0);
});

test('untrusted host cannot expand permissions and does not trigger an OS fallback',async t=>{
  const {call,ok,start,policy}=await fixture(t,'generic');
  const initial=await ok('start_task',{...start,wait_until_done:true});
  assert.equal(initial.status,'completed',initial.error);
  const snapshot=await ok('get_task',{task_id:initial.task_id,details:true,include_result:false});
  assert.equal(snapshot.approval_mode,undefined);
  assert.equal(snapshot.transport,undefined);
  const reply=await call('start_task',{...start,read_paths:[policy]});
  assert.ok(reply.isError);
  assert.match(reply.content[0].text,/trusted/);
});

test('Antigravity card receives Claude prompts by default over worker IPC',async t=>{
  const {call,ok,show,start}=await fixture(t,'agy',{'io.modelcontextprotocol/ui':{},'com.google.antigravity/ui':{entrypoints:['global']}});
  const task=await ok('start_task',{...start,provider:'claude',wait_until_done:true});
  assert.notEqual(task.status,'awaiting_approval');
  const card=await show(task.task_id);
  let revision, approval;
  for(let i=0;i<6&&!approval;i++){
    const response=await call('inline_event',{...card,action:'sync',revision});
    const data=JSON.parse(response.content[0].text);
    assert.notEqual(data.status,'failed',data.error);
    revision=data.revision;
    approval=response._meta?.approval;
  }
  assert.match(approval.text,/example.txt/);
  await ok('inline_message',{...card,token:approval.token,action:'allow'});
  const result=await ok('get_task',{task_id:task.task_id,include_result:true,wait_until_done:true});
  assert.equal(result.status,'completed',result.error);
  assert.equal(result.result,'allow');
});

test('Codex card defaults to agy ACP review, with native resume and a one-turn override',async t=>{
  const {call,ok,show,start,state}=await fixture(t);
  await writeFile(join(start.cwd,'example.txt'),'file');
  const task=await ok('start_task',{...start,wait_until_done:true});
  const card=await show(task.task_id);
  let approval,revision;
  for(let i=0;i<8&&!approval;i++){
    const response=await call('inline_event',{...card,action:'sync',revision});
    const snap=JSON.parse(response.content[0].text);
    assert.notEqual(snap.status,'failed',snap.error);
    revision=snap.revision;
    approval=response._meta?.approval;
  }
  assert.match(approval.text,/example.txt/);
  await ok('inline_message',{...card,action:'allow',token:approval.token});
  const finish=task=>ok('get_task',{task_id:task.task_id,details:true,include_result:true,wait_until_done:true});
  const first=await finish(task);
  assert.equal(first.status,'completed',first.error);
  assert.equal(first.result,'default:yes');
  const read=id=>readFile(join(state,id,'task.json'),'utf8').then(JSON.parse);
  const stored=await read(task.task_id);
  assert.equal(stored.agyAcp,true);
  assert.equal(stored.usageReports[0].cache_read_input_tokens,8);
  assert.equal(stored.trace.tools[0].status,'completed');
  const second=await ok('continue_task',{task_id:task.task_id,prompt:'next',approval_mode:'deny',permission_scope:'turn'});
  const denied=await finish(second);
  assert.equal(denied.result,'default:no',denied.error);
  const resumed=await read(second.task_id);
  assert.equal(stored.sessionId,resumed.sessionId);
  assert.equal(resumed.resumePermissions.approvalMode,'review');
  assert.equal(resumed.agyAcp,true);
});

test('ACP Auto consent cannot approve a later native fallback on the same card',async t=>{
  const {call,ok,show,start}=await fixture(t);
  await writeFile(join(start.cwd,'example.txt'),'file');
  const task=await ok('start_task',{...start,approval_mode:'auto',permission_scope:'turn'});
  assert.equal(task.status,'awaiting_approval');
  const card=await show(task.task_id);
  const sync=revision=>call('inline_event',{...card,action:'sync',revision});
  const first=await sync();
  const grant=first._meta.approval;
  assert.match(grant.text,/auto-review/);
  await ok('inline_message',{...card,action:'allow',token:grant.token});
  let revision, fallback;
  for(let i=0;i<8&&!fallback;i++){
    const update=await sync(revision);
    const snapshot=JSON.parse(update.content[0].text);
    assert.notEqual(snapshot.status,'failed',snapshot.error);
    revision=snapshot.revision;
    fallback=update._meta?.approval;
  }
  assert.match(fallback.text,/example.txt/);
  assert.notEqual(fallback.token,grant.token);
  assert.ok((await call('inline_message',{...card,action:'allow',token:grant.token})).isError);
  await ok('inline_message',{...card,action:'deny',token:fallback.token});
  const result=await ok('get_task',{task_id:task.task_id,include_result:true,wait_until_done:true});
  assert.equal(result.result,'auto:no',result.error);
});

test('Codex Auto combines all risks in one card decision and restores read-only on resume',async t=>{
  const {call,ok,show,start,state}=await fixture(t);
  const task=await ok('start_task',{...start,provider:'codex',context_mode:'native',access:'workspace-write',
    approval_mode:'auto',permission_scope:'turn',wait_until_done:true});
  assert.equal(task.status,'awaiting_approval');
  const card=await show(task.task_id);
  const result=await call('inline_event',{...card,action:'sync'});
  const info=result._meta.approval;
  assert.match(info.warning.title,/Codex/);
  assert.deepEqual(info.warning.items.map(item=>item.icon),['files','terminal','globe']);
  assert.match(info.text,/This turn/);
  assert.ok(!JSON.stringify(result.content).includes(info.token));
  assert.ok(!(await readdir(state).catch(()=>[])).includes(task.task_id));
  const decision={...card,action:'allow',token:info.token};
  await ok('inline_message',decision);
  assert.ok((await call('inline_message',decision)).isError);
  const got=await ok('get_task',{task_id:task.task_id,wait_until_done:true});
  assert.equal(got.status,'completed',got.error);
  const resume=await ok('continue_task',{task_id:task.task_id,prompt:'second',wait_until_done:true});
  assert.equal(resume.status,'starting'); // Return the ID before a live prompt can block.
  const next=await ok('get_task',{task_id:resume.task_id,wait_until_done:true});
  assert.equal(next.status,'completed',next.error);
  const trace=(await readFile(join(start.cwd,'turn-trace.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const opens=trace.filter(e=>['thread/start','thread/resume'].includes(e.method));
  assert.deepEqual(opens.map(({params:p})=>[p.sandbox,p.approvalPolicy,p.approvalsReviewer]),
    [['workspace-write','on-request','auto_review'],['read-only','on-request','user']]);
  assert.equal(trace.filter(e=>e.method==='turn/start').length,2);
});

test('model defaults bind to the live card, affect only new starts and never grant Shell',async t=>{
  const {call,ok,show,start,state,policy}=await fixture(t);
  const launch=opts=>ok('start_task',{...start,approval_mode:'deny',wait_until_done:true,...opts});
  const read=async id=>JSON.parse(await readFile(join(state,id,'task.json'),'utf8'));
  const first=await launch({});
  const card=await show(first.task_id), ro=await show(first.task_id,false);
  const sync=()=>ok('inline_event',{...card,action:'sync'});
  const save=(defaults,draft_id)=>ok('inline_message',{...card,action:'defaults',defaults,draft_id});
  const initial=(await sync()).permissions.defaults;
  assert.deepEqual(initial.tools,['web_fetch']);
  const defaults={web_fetch:false,permission_scope:'session'};
  for(const invalid of [ro,{...card,task:randomUUID()},{...card,model:'other'},{...card,defaults:{approval_mode:'auto'}},
    {...card,defaults:{web_search:true}}]){
    assert.ok((await call('inline_message',{action:'defaults',defaults,...invalid})).isError);
  }
  const saved=(await save(defaults)).defaults;
  assert.ok((await call('inline_message',{...card,action:'defaults',defaults})).isError);
  const after=(await sync()).permissions;
  assert.equal(after.defaults.scope,'session');
  assert.deepEqual(after.tools,['web_fetch']);
  assert.deepEqual(after.draft,{});
  const next=await ok('continue_task',{task_id:first.task_id,prompt:'normal follow-up',wait_until_done:true});
  assert.deepEqual((await read(next.task_id)).capabilities,['web_fetch']);
  const second=await launch({});
  assert.deepEqual((await read(second.task_id)).capabilities,[]);
  const explicit=await launch({web:true});
  assert.equal(explicit.status,'awaiting_approval');
  const confirmation=await show(explicit.task_id);
  const webTicket=await call('inline_event',{...confirmation,action:'sync'});
  await ok('inline_message',{...confirmation,action:'allow',token:webTicket._meta.approval.token});
  await ok('get_task',{task_id:explicit.task_id});
  const turn=await read(explicit.task_id);
  assert.deepEqual(turn.capabilities,['web_fetch']);
  assert.deepEqual(turn.resumePermissions.capabilities,[]);
  const other=await launch({model:'gemini-4-hydrogen-low'});
  assert.deepEqual((await read(other.task_id)).capabilities,['web_fetch']);
  const sibling=await show(second.task_id);
  const {key}=(await call('replay_event',{action:'list'}))._meta.replay;
  const selection={provider:'antigravity',model:initial.model};
  const fromHistory=(await call('replay_event',{key,action:'model_defaults',selection}))._meta.replay;
  assert.deepEqual(fromHistory.defaults,after.defaults);
  const change=(defaults,draft_id=saved.id)=>({...sibling,action:'defaults',defaults,draft_id});
  await ok('inline_event',{...sibling,action:'sync'});
  const update=await call('replay_manage',{action:'save_defaults',key,
    preference:{...selection,draft_id:saved.id,defaults:{permission_scope:'turn'}}});
  assert.ok(!update.isError,update.content[0].text);
  assert.ok((await call('inline_message',change({shell:true}))).isError);
  const refreshed=(await ok('inline_event',{...sibling,action:'sync'})).permissions;
  assert.equal(refreshed.defaults.scope,'turn');
  assert.equal(refreshed.defaults.id,update._meta.replay.defaults.id);
  assert.deepEqual(refreshed.tools,[]);
  await ok('inline_message',change({shell:true},refreshed.defaults.id));
  const pending=await launch({});
  assert.equal(pending.status,'awaiting_approval');
  assert.ok(!(await readdir(state)).includes(pending.task_id));
  const blocked=await show(pending.task_id);
  const ticket=await call('inline_event',{...blocked,action:'sync'});
  await ok('inline_message',{...blocked,action:'deny',token:ticket._meta.approval.token});
  const exact=await launch({capabilities:[]});
  assert.deepEqual((await read(exact.task_id)).capabilities,[]);
  const current=JSON.parse(await readFile(policy,'utf8'));
  current.limits={models:{antigravity:{'fixture-model':{shell:false}}}};
  await writeFile(policy,JSON.stringify(current));
  const limited=await launch({});
  assert.deepEqual((await read(limited.task_id)).capabilities,[]);
  const preview=(await ok('inline_event',{...sibling,action:'sync'})).permissions.defaults;
  assert.deepEqual(preview.available,['web_fetch']);
  assert.ok((await call('inline_message',{...change({shell:true}),draft_id:preview.id})).isError);
});

test('saved card settings apply to AI continuations without sending and respect scope and revision', async t=>{
  const {call,ok,show,start,state}=await fixture(t);
  const first=await ok('start_task',{...start,approval_mode:'deny',wait_until_done:true});
  const id=first.task_id;
  const read=id=>readFile(join(state,id,'task.json'),'utf8').then(JSON.parse);
  const before=await read(id);
  assert.deepEqual(before.capabilities,['web_fetch']);
  const [a,b,ro]=await Promise.all([show(id),show(id),show(id,false)]);
  const sync=(card,revision)=>ok('inline_event',{...card,action:'sync',revision});
  const save=(card,permissions,draft_id)=>ok('inline_message',{...card,action:'configure',permissions,draft_id});
  const request={capabilities:[],permission_scope:'turn'};
  const [,other,reader]=await Promise.all([sync(a),sync(b),sync(ro)]);
  assert.equal(reader.permissions,undefined);
  for(const invalid of [ro,{...a,task:randomUUID()},{...a,prompt:'unexpected'},{...a,silent:true}])
    assert.ok((await call('inline_message',{...invalid,action:'configure',permissions:request})).isError);
  for(const permissions of [{},{permission_scope:'session'},{read_paths:['relative']},{approval_mode:'auto'}])
    assert.ok((await call('inline_message',{...a,action:'configure',permissions})).isError);
  const saved=await save(a,request);
  assert.deepEqual(await read(id),before);
  const updated=await sync(b,other.revision);
  assert.deepEqual(updated.permissions.draft,{id:saved.draft_id,request});
  assert.ok((await call('inline_message',{...b,action:'configure'})).isError);
  const undo=await save(b,undefined,saved.draft_id);
  assert.ok((await call('inline_message',{...a,action:'configure',draft_id:saved.draft_id,permissions:request})).isError);
  assert.deepEqual((await sync(a)).permissions.draft,{id:undo.draft_id});
  await save(a,request,undo.draft_id);
  const next=async (task_id,options={})=>{
    const got=await ok('continue_task',{task_id,prompt:start.prompt,wait_until_done:true,...options});
    assert.equal(got.status,'completed',got.error);
    return read(got.task_id);
  };
  const second=await next(id,{web:true});
  assert.deepEqual(second.capabilities,[]);
  assert.deepEqual(second.resumePermissions.capabilities,before.capabilities);
  assert.equal(second.source,'initiator');
  assert.ok(!(await readdir(join(state,id))).includes('.next-permissions.json'));
  const third=await next(second.id);
  assert.deepEqual(third.capabilities,before.capabilities);
  const live=await show(third.id);
  await sync(live);
  await save(live,{capabilities:[],permission_scope:'session'});
  const pending=await ok('continue_task',{task_id:third.id,prompt:start.prompt,capabilities:['web_fetch'],
    access:'workspace-write',permission_scope:'turn',wait_seconds:0});
  assert.equal(pending.status,'awaiting_approval');
  const approval=(await call('inline_event',{...live,action:'sync'}))._meta.approval;
  assert.match(approval.text,/This turn .*Workspace writes/);
  await ok('inline_message',{...live,action:'allow',token:approval.token});
  const result=await ok('get_task',{task_id:pending.task_id,wait_until_done:true});
  assert.equal(result.status,'completed',result.error);
  const fourth=await read(pending.task_id);
  assert.equal(fourth.access,'workspace-write');
  assert.deepEqual(fourth.capabilities,[]);
  const fifth=await next(fourth.id);
  assert.deepEqual(fifth.capabilities,[]);
  assert.equal(fifth.access,'read-only');
});

test('saving never grants expanded access and undo invalidates an outstanding approval',async t=>{
  const {call,ok,show,start,policy,state}=await fixture(t);
  const {task_id}=await ok('start_task',{...start,approval_mode:'deny',wait_until_done:true});
  const card=await show(task_id);
  const sync=()=>call('inline_event',{...card,action:'sync'});
  await sync();
  const {draft_id}=await ok('inline_message',{...card,action:'configure',permissions:{read_paths:[policy]}});
  assert.equal((await sync())._meta?.approval,undefined);
  const pending=await ok('continue_task',{task_id,prompt:start.prompt,wait_seconds:0});
  assert.equal(pending.status,'awaiting_approval');
  const {token,paths}=(await sync())._meta.approval;
  assert.deepEqual(paths,[{path:policy,directory:false}]);
  const undone=await ok('inline_message',{...card,action:'configure',draft_id});
  await ok('inline_message',{...card,action:'allow',token});
  const failed=await ok('get_task',{task_id:pending.task_id,wait_seconds:0});
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/permissions changed/i);
  assert.ok(!(await readdir(state)).includes(pending.task_id));
  const saved=await ok('inline_message',{...card,action:'configure',draft_id:undone.draft_id,permissions:{capabilities:[]}});
  const reopened=await show(task_id);
  const draft=(await ok('inline_event',{...reopened,action:'sync'})).permissions.draft;
  assert.equal(draft.id,saved.draft_id);
  assert.equal(draft.request.permission_scope,'turn');
  await ok('inline_message',{...reopened,action:'send',prompt:start.prompt});
  const child=JSON.parse(await readFile(join(state,task_id,'task.json'),'utf8')).continuedBy;
  const resumed=await ok('get_task',{task_id:child,wait_until_done:true});
  assert.equal(resumed.status,'completed',resumed.error);
  const record=JSON.parse(await readFile(join(state,child,'task.json'),'utf8'));
  assert.equal(record.source,'card');
  assert.deepEqual(record.capabilities,[]);
  assert.deepEqual(record.resumePermissions.capabilities,['web_fetch']);
});

test('one-click stop is scoped to the live public turn and drops queued replies on sibling cards',async t=>{
  const {call,ok,show,start,state}=await fixture(t);
  const first=await ok('start_task',{...start,approval_mode:'deny',wait_until_done:true});
  assert.equal(first.status,'completed');
  const old=await show(first.task_id);
  const sync=card=>ok('inline_event',{...card,action:'sync'});
  const stop=card=>call('inline_message',{...card,action:'stop'});
  assert.equal((await sync(old)).canStop,undefined);
  const second=await ok('continue_task',{task_id:first.task_id,prompt:'HANG_FIXTURE',wait_seconds:0});
  const id=second.task_id;
  try {
    const [a,b,ro]=await Promise.all([show(id),show(id),show(id,false)]);
    assert.ok((await stop(a)).isError); // no live snapshot yet
    const [live,other,readOnly]=await Promise.all([sync(a),sync(b),sync(ro)]);
    assert.ok(live.canStop&&other.canStop);
    assert.equal(readOnly.canStop,undefined);
    const saved=await ok('inline_message',{...a,action:'configure',permissions:{capabilities:[]}});
    const configured=await sync(b);
    assert.ok(configured.canStop);
    assert.deepEqual(configured.permissions.current,live.permissions.current);
    assert.equal(configured.permissions.draft.id,saved.draft_id);
    await ok('inline_message',{...a,action:'configure',draft_id:saved.draft_id});
    for(const invalid of [ro,old,{...a,task:first.task_id},{...a,task:randomUUID()},{...a,permissions:{}},{...a,steer:true}]){
      assert.ok((await stop(invalid)).isError);
    }
    const owner=join(state,first.task_id,'operator');
    await writeFile(owner,JSON.stringify({pid:process.pid,held:true}),{flag:'wx'});
    try { assert.ok((await stop(a)).isError); }
    finally { await unlink(owner); }
    const queue=await ok('inline_message',{...b,action:'send',prompt:'do not run'});
    assert.ok(queue.pending);
    const before=await sync(b);
    assert.ok(before.pending);
    const watching=ok('inline_event',{...b,action:'sync',revision:before.revision});
    const answer=await ok('inline_message',{...a,action:'stop'});
    assert.equal(answer.requested,true);
    await watching;
    const after=await sync(b);
    assert.ok(after.stopping||after.status==='cancelled');
    assert.equal(after.pending,false);
    const result=await ok('get_task',{task_id:id,wait_until_done:true,include_result:false});
    assert.equal(result.status,'cancelled');
    for(const card of [a,b,ro]){
      const last=await sync(card);
      assert.equal(last.status,'cancelled');
      assert.ok(!last.pending&&!last.canStop&&!last.stopping&&!last.next);
    }
    assert.ok((await stop(b)).isError);
    assert.equal((await readdir(state)).filter(name=>/^[a-f0-9-]{36}$/.test(name)).length,2);
  } finally {
    await call('cancel_task',{task_id:id});
    await call('get_task',{task_id:id,wait_seconds:5,include_result:false});
  }
});
