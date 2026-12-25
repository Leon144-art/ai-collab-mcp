import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Script } from 'node:vm';
import { Manager } from '../.test-dist/manager.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const target = task => ({ conversationId:task.rootId, taskId:task.id, round:task.round });
const send = (task, prompt, direct = false) => ({ action:'send', target:target(task), prompt, direct });
async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'collab-i-'));
  const policy = await fixturePolicy(cwd);
  const stateDir = join(cwd,'state'), codexBin = resolve('test/fixtures/fake-provider.mjs');
  const manager = new Manager({ stateDir, codexBin, maxConcurrent:2, modelPolicyPath:policy });
  const processes = [];
  const abort = new AbortController();
  t.after(async () => {
    abort.abort();
    for (const child of processes) if (child.exitCode === null && child.signalCode === null) {
      child.kill(); await once(child,'exit');
    }
    for (const task of (await manager.get()).tasks) {
      if (['starting','running'].includes(task.status)) {
        await manager.cancel(task.task_id, undefined, true);
        await finish(task.task_id);
      }
    }
    await rm(cwd,{recursive:true,force:true});
  });
  async function finish(id) {
    await manager.get(id,undefined,undefined,0,false,undefined,undefined,{untilDone:true});
    return manager.store.read(id);
  }
  async function start(prompt = 'first') {
    const {task_id:id} = await manager.start({provider:'codex',model:'fixture-model',cwd,prompt,session_name:'同名',inherit_model_config:false},false);
    return prompt.includes('CONTROLLED') ? manager.store.read(id) : finish(id);
  }
  async function open(...roots) {
    const child = spawn(process.execPath,['dist/viewer.js','--interact',...roots.map(task => task.id)],{
      env:{...process.env, CODEX_HOME:cwd, AI_COLLAB_MODEL_POLICY_FILE:policy, AI_COLLAB_STATE_DIR:stateDir,AI_COLLAB_CODEX_BIN:codexBin},
      stdio:['ignore','pipe','inherit'],
    });
    processes.push(child);
    const [data] = await once(child.stdout,'data');
    const url = new URL(data.toString().trim().split('\n').at(-1));
    const origin = url.origin;
    const key = url.hash.slice(1);
    const page = await (await fetch(origin)).text();
    assert.ok(!page.includes(key));
    assert.ok(page.includes('id="compose"'));
    new Script(page.match(/<script>([\s\S]+)<\/script>/)[1]);
    async function post(action, overrides = {}) {
      const response = await fetch(origin+'/action',{method:'POST', headers:{
        origin,authorization:'Bearer '+key,'content-type':'application/json',...overrides,
      },body:JSON.stringify(action)});
      if (response.status === 404) return {denied:true};
      return response.json();
    }
    const subscribe = async () => {
      const stream = await fetch(origin+'/events/'+key,{signal:abort.signal});
      const lines = createInterface({input:(await import('node:stream')).Readable.fromWeb(stream.body)})[Symbol.asyncIterator]();
      return async predicate => {
        for (;;) {
          const {value,done} = await lines.next();
          assert.ok(!done);
          if (!value.startsWith('data: ')) continue;
          const row = JSON.parse(value.slice(6));
          if (predicate(row)) return row;
        }
      };
    };
    return { post, subscribe, child };
  }
  async function shared(task) {
    const socket = join(stateDir, 's');
    const child = fork(resolve('dist/viewer.js'), [socket], { cwd:stateDir,env:{CODEX_HOME:cwd},execArgv:[] });
    processes.push(child);
    await once(child,'message');
    child.disconnect();
    const connection = createConnection(socket, () => connection.end(task.id));
    let output = '';
    for await (const data of connection) output += data;
    const url = new URL(JSON.parse(output).view_url);
    const attempted = await fetch(url.origin+'/action',{method:'POST',body:'{}',
      headers:{origin:url.origin,authorization:'Bearer '+url.hash.slice(1),'content-type':'application/json'}});
    assert.equal(attempted.status,404);
    for (const part of ['request','tools','files']) {
      const response = await fetch(url.origin+'/inspect/'+task.rootId+'/'+task.id+'/'+part,
        {headers:{authorization:'Bearer '+url.hash.slice(1)}});
      assert.equal(response.status,404);
    }
    const stream = await fetch(url.origin+'/events/'+url.hash.slice(1),{signal:abort.signal});
    const body = (await import('node:stream')).Readable.fromWeb(stream.body);
    const lines = createInterface({input:body});
    for await (const line of lines) {
      assert.doesNotMatch(line,/SECRET_DIRECT/);
      if (line.startsWith('data: ') && JSON.parse(line.slice(6)).id === task.id) {
        body.destroy();
        assert.match(line,/私聊内容已隐藏/);
        return;
      }
    }
    assert.fail('missing redacted turn');
  }
  return { manager, start, finish, open, shared, cwd, policy };
}

test('operator is scoped, uses original lock and keeps direct content out of shared surfaces', {timeout:15000}, async t => {
  const {start,open,manager,finish,shared} = await setup(t);
  const first = await start(), other = await start();
  const {post,subscribe} = await open(first);
  const peer = await open(first);
  const action = send(first,'do not send');
  for (const headers of [{origin:'https://invalid.example'}, {authorization:'Bearer invalid'}, {'content-type':'text/plain'}]) {
    assert.ok((await post(action,headers)).denied);
  }
  assert.ok((await post({...action,sender:'user'})).error);
  assert.ok((await post(send(other,'wrong'))).error);
  assert.ok((await post({...action,target:{...target(first),round:2}})).error);
  assert.ok((await post({action:'take',target:target(first)})).status);
  await assert.rejects(manager.continue({task_id:first.id,prompt:'no'}),/接管/);
  await assert.rejects(manager.control({task_id:first.id,operation:'compact'}),/接管/);
  assert.ok((await peer.post(action)).error);
  const events = await subscribe();
  const direct = send(first,'SECRET_DIRECT ECHO_INPUT_FIXTURE', true);
  const pair = await Promise.all([post(direct),post(direct)]);
  assert.equal(pair.filter(r => r.status).length,1);
  let response, confirmed;
  await events(e => {
    if (e.round === 2 && e.status === 'completed') response = e;
    if (e.state?.status === '第 2 轮已收到回复。') confirmed = true;
    return confirmed && response;
  });
  assert.equal(response.sender, '用户本人');
  assert.match(response.answer,/SECRET_DIRECT/);
  const task = await finish(response.id);
  assert.equal(task.resumeSessionId, first.sessionId);
  assert.equal(task.privateTurn,true);
  await shared(task);
  assert.match(task.result,/Sender: user \(direct\)/);
  assert.doesNotMatch(JSON.stringify(await manager.get(task.id,0,1000)),/SECRET_DIRECT/);
  assert.doesNotMatch(JSON.stringify(await manager.get()),/SECRET_DIRECT/);
  assert.doesNotMatch(await readFile(manager.store.records.path(task),'utf8'),/SECRET_DIRECT/);
  assert.ok((await post({action:'release',target:target(task),acknowledgeHistory:false})).error);
  assert.ok((await post({action:'release',target:target(task),acknowledgeHistory:true})).status);
  const next = await manager.continue({ task_id:task.id, prompt:'after release' });
  assert.equal((await finish(next.task_id)).status,'completed');
  assert.equal((await manager.get()).tasks.length,4);
});

test('explicit public notices attach only to the selected next requests and never launch a model', {timeout:10000}, async t => {
  const {start,open,manager,finish} = await setup(t);
  const a = await start(), b = await start(), c = await start();
  const {post} = await open(a,b);
  const note = {action:'notify',targets:[target(a),target(b)],prompt:'notice only'};
  assert.ok((await post({...note,targets:[target(a),target(c)]})).error);
  assert.equal((await post(note)).results.filter(r=>r.status).length,2);
  assert.equal((await manager.get()).tasks.length,3);
  assert.ok((await post({action:'clear',target:target(b)})).status);
  assert.equal((await manager.store.read(b.id)).notice,undefined);
  assert.equal((await manager.store.read(c.id)).notice,undefined);
  const next = await manager.continue({task_id:a.id,prompt:'ECHO_INPUT_FIXTURE'});
  const done = await finish(next.task_id);
  assert.match(done.result,/Direct notice from the user \(no separate reply\):\nnotice only/);
  assert.deepEqual((await manager.get(done.id)).route.notice,{sender:'user',recipient:'agent',reply_required:false});
  assert.ok((await post(note)).results[0].error);
  const final = await manager.continue({task_id:done.id,prompt:'ECHO_INPUT_FIXTURE'});
  assert.doesNotMatch((await finish(final.task_id)).result,/notice only/);
});

test('taking control does not cancel generation, and stopping it does not send a follow-up', {timeout:10000}, async t => {
  const {start,open,manager,finish} = await setup(t);
  const first = await start('CONTROLLED_EXIT_FIXTURE');
  const {post,child} = await open(first);
  const selection = {target:target(first)};
  assert.ok((await post({...selection,action:'take'})).status);
  await assert.rejects(manager.cancel(first.id), /接管/);
  assert.ok((await post({...selection,action:'stop'})).status);
  assert.equal((await finish(first.id)).status,'cancelled');
  assert.equal((await manager.get()).tasks.length,1);
  child.kill();
  await once(child,'exit');
  assert.equal((await manager.store.owner(first.rootId)).held,true);
  await assert.rejects(manager.continue({task_id:first.id,prompt:'no'}), /接管/);
  const reopened = await open(first);
  assert.ok((await reopened.post({...selection,action:'release',acknowledgeHistory:false})).status);
  assert.equal(await manager.store.owner(first.rootId),undefined);
});

for (const revoked of [false,true]) test('queue rechecks target, completion and permission on release, revoked='+revoked, {timeout:10000}, async t => {
  const {start,open,manager,cwd,policy} = await setup(t);
  const task = await start('CONTROLLED_EXIT_FIXTURE');
  const {post,subscribe} = await open(task);
  const job = {...send(task,'queued'),action:'queue'};
  assert.ok((await post(send(task,'not now'))).error);
  assert.ok((await post(job)).status);
  assert.ok((await post(job)).error);
  const peer = await open(task);
  assert.ok((await peer.post(job)).error);
  assert.ok((await peer.post({action:'take',target:target(task)})).error);
  assert.ok((await post({action:'withdraw',target:target(task)})).status);
  assert.ok((await post(job)).status);
  const replay = await subscribe();
  await replay(e=>e.state?.queued===task.id);
  assert.equal((await manager.get()).tasks.length,1);
  // Revoke only after the first CLI has started. Both worker and admission
  // may observe it. Neither path may create a second task.
  for (let i=0;i<50;i++) {
    try { await readFile(join(cwd,'provider.pid')); break; } catch { await delay(20); }
  }
  if (revoked) await writeFile(policy,JSON.stringify({version:1,enabled:false,models:{}}));
  await writeFile(join(cwd,'exit-provider'),'');
  if (revoked) await replay(e=>e.state?.status?.includes('停止排队') || e.state?.status?.includes('排队已停止'));
  else assert.equal((await replay(e=>e.round===2 && e.status==='completed')).answer,'fixture:queued');
  assert.equal((await manager.get()).tasks.length,revoked ? 1 : 2);
});
