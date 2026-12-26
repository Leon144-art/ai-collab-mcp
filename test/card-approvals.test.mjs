import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile, readdir } from 'node:fs/promises';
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
  const request = {...start,read_paths:[policy],wait_until_done:true};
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
  const {call,start,policy}=await fixture(t,'generic');
  const reply=await call('start_task',{...start,read_paths:[policy]});
  assert.ok(reply.isError);
  assert.match(reply.content[0].text,/trusted/);
});

test('Antigravity card can resolve a Claude tool prompt over worker IPC',async t=>{
  const {call,ok,show,start}=await fixture(t,'agy',{'io.modelcontextprotocol/ui':{},'com.google.antigravity/ui':{entrypoints:['global']}});
  const task=await ok('start_task',{...start,provider:'claude',approval_mode:'review',wait_until_done:true});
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
