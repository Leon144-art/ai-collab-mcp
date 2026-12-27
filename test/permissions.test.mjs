import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { failureLabel } from '../.test-dist/view-data.js';
import { Harness } from '../.test-dist/harness.js';
import { Manager } from '../.test-dist/manager.js';
import { InlineCards } from '../.test-dist/inline.js';
import { readTargets, verifyTargets } from '../.test-dist/local-dialog.js';
import { launchPermissions, expansion, permissionSchema, permissionMessage, cardDetails } from '../.test-dist/permissions.js';
import { invocation } from '../.test-dist/providers/index.js';
import { createReviewDriver } from '../.test-dist/providers/claude-review.js';
import { createAppDriver } from '../.test-dist/providers/codex-app.js';
import { permissionSandbox } from './fixtures/permission-sandbox.mjs';

async function setup(t) {
  const {root,path,args,settings,cleanup}=await permissionSandbox();
  const m = new Manager(settings);
  m.approvePermissions = async () => assert.fail('unexpected expansion');
  const finish = async id => m.get(id,undefined,undefined,0,true,undefined,undefined,{untilDone:true});
  t.after(async () => {
    for (const entry of (await m.get()).tasks) if (['starting','running'].includes(entry.status)) {
      await m.cancel(entry.task_id); await finish(entry.task_id);
    }
    await cleanup();
  });
  return {m,root,path,finish,args};
}
function settings(task) {
  assert.equal(task.status,'completed',task.error);
  const {args} = JSON.parse(task.result);
  return JSON.parse(args[args.indexOf('--settings')+1]);
}

test('agy grants only specified targets after local confirmation and forgets them on continuation',async t=>{
  const {m,root,path,finish,args} = await setup(t);
  const request = {...args, approval_mode:'deny', read_paths:[path,root]};
  await assert.rejects(m.start({...request,approved:true}),/approved/);
  await assert.rejects(m.start({...args,approval_mode:'review'},'native'),/terminal|native/i);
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

test('system mode allows a card to request a turn but not approve it, retry a failed delivery, or attach options to steer',async t=>{
  const {m,root,path,finish,args}=await setup(t);
  const first=await finish((await m.start({...args, approval_mode:'deny', prompt:'INCOMPLETE_TURN_FIXTURE'})).task_id);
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
  const first=await finish((await m.start({...args,approval_mode:'deny'})).task_id);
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

test('temporary Shell restores session tools, while session edits persist across later overrides',()=>{
  const launch=(options,parent)=>launchPermissions('antigravity',options,parent);
  const base=launch({capabilities:['web_fetch']});
  const both=['web_fetch','shell'];
  const once=launch({permission_scope:'turn',capabilities:both},base);
  assert.deepEqual(once.capabilities,both);
  assert.deepEqual(launch({},once),base);
  const keep=launch({permission_scope:'session',capabilities:both},base);
  assert.deepEqual(launch({},keep).capabilities,both);
  const pause=launch({permission_scope:'turn',capabilities:['web_fetch']},keep);
  assert.deepEqual(launch({},pause),keep);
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

test('live review defaults respect the transport, per-provider policy and explicit request in order',async t=>{
  const {m,args,path}=await setup(t);
  const cfg=JSON.parse(await readFile(path,'utf8'));
  const save=approval_defaults=>writeFile(path,JSON.stringify({...cfg,approval_defaults}));
  // Capture just the launch parameters. No CLI or operating-system dialog.
  m.launch=async task=>task;
  assert.equal((await m.start({...args,provider:'claude'})).approval_mode,'review');
  assert.equal((await m.start({...args,provider:'claude',approval_mode:'deny'})).approval_mode,undefined);
  assert.equal((await m.start({...args,provider:'codex'})).approval_mode,undefined);
  assert.equal((await m.start(args)).approval_mode,'review');
  await save({claude:'deny'});
  assert.equal((await m.start(args)).transport,'acp');
  await save({claude:'deny',antigravity:'deny',codex:'review'});
  assert.equal((await m.start({...args,provider:'claude'})).approval_mode,undefined);
  assert.equal((await m.start({...args,provider:'codex'})).approval_mode,undefined);
  assert.equal((await m.start(args)).transport,undefined);
  assert.equal((await m.start({...args,approval_mode:'review'})).transport,'acp');
  await save({claude:'auto'});
  await assert.rejects(m.start(args),/invalid/);
});

test('temporary denial keeps ACP available for review and saved sessions keep their own mode',()=>{
  const launch=(provider,options,parent,mode)=>launchPermissions(provider,options,parent,undefined,true,mode);
  for(const provider of ['antigravity','claude','codex']){
    const baseline=launch(provider,{});
    assert.equal(baseline.approvalMode,'review');
    assert.equal(baseline.access,'read-only');
    const first=launch(provider,{approval_mode:'deny',permission_scope:'turn'});
    assert.equal(first.approvalMode,undefined);
    if(provider==='antigravity')assert.equal(first.agyAcp,true);
    assert.deepEqual(launch(provider,{},first,'deny'),baseline);
    const denied=launch(provider,{approval_mode:'deny'});
    assert.deepEqual(launch(provider,{},denied,'review'),denied);
    const temporary=launch(provider,{approval_mode:'review',permission_scope:'turn'},undefined,'deny');
    const resumed=launch(provider,{},temporary);
    assert.equal(resumed.approvalMode,undefined);
    if(provider==='antigravity')assert.equal(resumed.agyAcp,true);
  }
  assert.equal(launchPermissions('dsh',{}).approvalMode,undefined);
});

test('cancelled permission requests do not reserve the target or trigger model work',async t=>{
  const {m,args,finish}=await setup(t);
  const abort = new AbortController();
  const first = await finish((await m.start({...args,approval_mode:'deny'})).task_id);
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

test('native approval modes respect transport, scope and explicit auto consent',async t=>{
  const {m,args,path}=await setup(t);
  const cfg=JSON.parse(await readFile(path,'utf8'));
  const launched=[];
  m.launch=async task=>{launched.push(task);return task};
  await assert.rejects(m.start({...args,approval_mode:'auto'}),/unexpected expansion/);
  await assert.rejects(m.start({...args,approval_mode:'auto',capabilities:['shell']}),/unexpected expansion/);
  assert.equal(launched.length,0);
  const identity={provider:'antigravity',contextMode:'clean'};
  const launch=(data,parent)=>launchPermissions('antigravity',data,parent);
  const agy=launch({approval_mode:'review'});
  assert.equal(agy.agyAcp,true);
  const auto=launch({approval_mode:'auto',permission_scope:'turn'},agy);
  assert.deepEqual(expansion(identity,auto,agy),['auto_review']);
  assert.deepEqual(launch({},auto),agy);
  assert.equal(launch({approval_mode:'deny'},agy).agyAcp,true);
  const legacy=launch({approval_mode:'deny'});
  assert.deepEqual(launch({},legacy),legacy);
  assert.throws(()=>launch({approval_mode:'review'},legacy),/headless/);
  for(const [provider,app] of [['codex',false],['dsh',false],['dsh',true]])
    assert.throws(()=>launchPermissions(provider,{approval_mode:'auto'},undefined,undefined,app),/unavailable/);
  const claude=launchPermissions('claude',{approval_mode:'auto',capabilities:['shell','web_fetch']});
  const cli=invocation({...claude,provider:'claude',cwd:'/tmp',contextMode:'clean',prompt:'x'},{claudeBin:'claude'});
  assert.equal(cli.args[cli.args.indexOf('--permission-mode')+1],'auto');
  assert.ok(cli.args.includes('--restricted') && cli.args.includes('stdio'));
  assert.ok(!cli.args.includes('--allowedTools'));
  const sandbox=JSON.parse(cli.args[cli.args.indexOf('--settings')+1]).sandbox;
  assert.equal(sandbox.allowUnsandboxedCommands,false);
  assert.deepEqual(sandbox.network.deniedDomains,['*']);
  assert.match(cli.args[cli.args.indexOf('--tools')+1],/Bash,WebFetch/);
  await writeFile(path,JSON.stringify({...cfg,approval_defaults:{antigravity:'review'}}));
  const fresh=await m.start(args);
  assert.equal(fresh.transport,'acp');
  assert.equal(fresh.approval_mode,'review');
  assert.equal((await m.start({...args,approval_mode:'deny'})).transport,undefined);
});

test('ACP validates negotiated mode before sending and accepts only one-shot prompts for the active session',async t=>{
  const {createAcpDriver}=await import('../.test-dist/providers/agy-acp.js');
  const {randomUUID}=await import('node:crypto');
  const {root,path}=await setup(t);
  let asks=0;
  const sessionId=randomUUID(),model='fixture-model-medium';
  const prompts=[];
  let approve=true;
  async function init(mode='review',capabilities=[]) {
    const id=randomUUID();
    const task={id,rootId:id,provider:'antigravity',model,agyAcp:true,capabilities,approvalMode:mode,access:'read-only',cwd:root};
    const d=await createAcpDriver(task,{command:'agy',input:'payload',env:{},args:[]},root,async(_,text)=>{asks++;prompts.push(text);return approve});
    const send=input=>d.handle(JSON.stringify(input));
    assert.ok(!d.invocation.input.includes('payload'));
    send({id:1,result:{protocolVersion:1}});
    send({id:2,result:{sessionId,models:{availableModels:[{modelId:model}]},modes:{availableModes:[{id:'auto'},{id:'default'}]}}});
    const setup=JSON.parse(send({id:3,result:{}}).send);
    assert.equal(setup.params.value,mode==='auto'?'auto':'default');
    return {d,send};
  }
  const ready=(send,mode)=>send({id:4,result:{configOptions:[
    {id:'model',currentValue:'fixture-model'},{id:'thought_level',currentValue:'medium'},{id:'mode',currentValue:mode}]}});
  assert.match(ready((await init('auto')).send,'default').event.error,/did not confirm/);
  const {d,send}=await init();
  assert.equal(JSON.parse(await ready(send,'default').prepare()).method,'session/prompt');
  const toolCall={toolCallId:'id',name:'read_file',kind:'read',rawInput:{Path:path}};
  const options=[{kind:'allow_once',optionId:'one'},{kind:'allow_always',optionId:'always'}];
  const request=patch=>send({method:'session/request_permission',id:2,params:{sessionId,toolCall,options,...patch}});
  for(const patch of [{sessionId:randomUUID()},{options:options.slice(1)},{toolCall:{...toolCall,args:{Path:root}}},
    {toolCall:{...toolCall,name:'write_file',kind:'edit'}},{toolCall:{...toolCall,name:'run_command'}},
    {toolCall:{...toolCall,rawInput:{Path:root}}}]) {
    const result=request(patch);
    assert.equal(JSON.parse(result.send??await result.prepare()).result.outcome.outcome,'cancelled');
  }
  assert.equal(asks,0);
  assert.equal(JSON.parse(await request({}).prepare()).result.outcome.optionId,'one');
  const pending=request({});
  d.close();
  assert.equal(await pending.prepare(),'');
  assert.equal(asks,1);

  const command={toolCallId:'cmd',name:'run_command',kind:'execute',status:'pending'};
  const once=[...options,{kind:'reject_once',optionId:'no'}];
  async function commandSession(mode,tools) {
    const driver=await init(mode,tools);
    await ready(driver.send,mode==='auto'?'auto':'default').prepare();
    return async (args,opts=once,patch={})=>{
      const update=driver.send({method:'session/request_permission',id:7,params:{sessionId,options:opts,
        toolCall:{...command,args,rawInput:args,...patch}}});
      return JSON.parse(update.send??await update.prepare()).result.outcome;
    };
  }
  const args={CommandLine:'wc -c probe.txt',toolSummary:'untrusted summary',WaitMsBeforeAsync:5000};
  const run=await commandSession('auto',['shell','web_fetch']);
  for (const bypass of [undefined,false,true]) {
    const input=bypass===undefined?args:{...args,BypassSandbox:bypass};
    assert.equal((await run(input)).optionId,'one');
    assert.match(prompts.at(-1),/wc -c probe.txt/);
    assert.doesNotMatch(prompts.at(-1),/untrusted summary|WaitMs/);
  }
  approve=false;
  assert.equal((await run(args)).optionId,'no');
  const count=asks;
  for (const [mode,tools] of [['review',['shell']],['auto',['web_fetch']]])
    assert.equal((await (await commandSession(mode,tools))(args)).optionId,'no');
  assert.equal((await run({...args,BypassSandbox:'false'})).optionId,'no');
  assert.equal((await run(args,once,{kind:'edit'})).optionId,'no');
  assert.equal((await run(args,[...once,options[0]])).optionId,'no');
  assert.equal((await run(args,[...once,{kind:'allow_always',optionId:'no'}],{kind:'edit'})).outcome,'cancelled');
  assert.equal(asks,count);
});

test('permission warnings cover switching from manual review to direct workspace edits across providers',()=>{
  for (const provider of ['antigravity','claude']) {
    const target={provider,contextMode:'clean'};
    const parent={...target,...launchPermissions(provider,{access:'workspace-write',approval_mode:'review'})};
    const direct=launchPermissions(provider,{approval_mode:'deny'},parent);
    const warning=cardDetails(target,expansion(target,direct,parent),direct,'session').warning;
    assert.deepEqual(warning.items.map(item=>item.icon),['files']);
    assert.equal(expansion(target,direct,{...target,...direct}),undefined);
  }
});

test('Native Auto accepts a read-only starting sandbox and respects owner limits',async t=>{
  const launch=(data,app=true,limits)=>launchPermissions('codex',{approval_mode:'auto',...data},undefined,limits,app);
  assert.equal(launch({}).access,'read-only');
  assert.throws(()=>launch({},true,{workspace_write:false}),/workspace_write/);
  const agy=(data,limits)=>launchPermissions('antigravity',{approval_mode:'auto',capabilities:['shell'],...data},undefined,limits);
  assert.throws(()=>agy({},{workspace_write:false}),/workspace_write/);
  assert.throws(()=>agy({},{web_tools:false}),/web_tools/);
  const online=agy({web:true});
  const {m:manager} = await setup(t);
  const active={...online,provider:'antigravity',status:'running',cwd:'/project'};
  assert.throws(()=>manager.checkWriter([active],'/project/sub','codex',launch({})),/overlapping directory/);
  assert.doesNotThrow(()=>manager.checkWriter([active],'/project','antigravity',agy({approval_mode:'review'})));
  assert.doesNotThrow(()=>manager.checkWriter([active],'/other','codex',launch({})));
  const identity={provider:'antigravity',contextMode:'clean'};
  assert.deepEqual(cardDetails(identity,expansion(identity,online),online,'turn').warning.items.map(x=>x.icon),
    ['files','terminal','globe']);
  assert.throws(()=>launch({access:'workspace-write'},false),/unavailable/);
  assert.throws(()=>launch({access:'workspace-write',web:false},true,{web_tools:false}),/network/);
  const grants=launch({access:'workspace-write'});
  const target={provider:'codex',contextMode:'native'};
  const parent={...target,...grants};
  assert.equal(grants.approvalMode,'auto');
  assert.equal(expansion(target,launchPermissions('codex',{},parent,undefined,true),parent),undefined);
});

test('Codex Auto checks the effective reviewer and sandbox before sending a turn and records scoped decisions',()=>{
  const task={provider:'codex',appServer:true,approvalMode:'auto',access:'workspace-write',contextMode:'native',
    sessionPolicy:'resumable',cwd:'/tmp',model:'fixture-model',resumeSessionId:'thread',prompt:'example'};
  const cli=invocation(task,{codexBin:'codex'});
  function resume(overrides,access=task.access){
    const session={...task,access};
    const driver=createAppDriver(session,cli,task.cwd);
    const send=obj=>driver.handle(JSON.stringify(obj));
    const open=JSON.parse(send({id:'init',result:{}}).send.trim().split('\n')[1]).params;
    assert.equal(open.approvalPolicy,'on-request');
    assert.equal(open.approvalsReviewer,'auto_review');
    assert.equal(open.sandbox,access);
    const reply=send({id:'open',result:{thread:{id:'thread'},model:task.model,approvalPolicy:'on-request',
      approvalsReviewer:'auto_review',sandbox:{type:'workspaceWrite',networkAccess:false},...overrides}});
    return {reply,send};
  }
  for(const bad of [{approvalsReviewer:'user'},{approvalsReviewer:undefined},{approvalPolicy:'never'},
    {sandbox:{type:'dangerFullAccess'}},{sandbox:{type:'workspaceWrite',networkAccess:true}}]){
    const {reply}=resume(bad);
    assert.ok(reply.finish);
    assert.equal(reply.send,undefined);
  }
  const readOnly=resume({sandbox:{type:'readOnly',networkAccess:false}},'read-only');
  assert.equal(JSON.parse(readOnly.reply.send).method,'turn/start');
  assert.ok(resume({},'read-only').reply.finish);
  const {reply,send}=resume({});
  assert.equal(JSON.parse(reply.send).method,'turn/start');
  assert.ok(send({id:'start',result:{turn:{id:'turn'}}}).ready);
  const params={threadId:'thread',turnId:'turn',reviewId:'r',action:{type:'command',stdin:'secret'}};
  const notify=(phase,overrides)=>send({method:'item/autoApprovalReview/'+phase,params:{...params,...overrides}}).event.tools;
  assert.equal(notify('started',{threadId:'other'}),undefined);
  const [pending]=notify('started');
  const [done]=notify('completed',{review:{status:'approved'}});
  assert.equal(pending.status,'running');
  assert.equal(done.id,pending.id);
  assert.equal(done.status,'completed');
  assert.equal(notify('completed',{review:{status:'denied'}})[0].status,'failed');
  assert.ok(!JSON.stringify([pending,done]).includes('secret'));
});
