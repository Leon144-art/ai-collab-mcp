import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {Manager} from '../.test-dist/manager.js';
import {parse} from '../.test-dist/providers/dsh.js';
import {setTimeout as delay} from 'node:timers/promises';
const root=await mkdtemp(join(tmpdir(),'dsh-test-'));
const policy=join(root,'fixture.json');
const model='deepseek-official/deepseek-flash';
const settings={stateDir:join(root,'state'),conversationsDir:join(root,'conversations'),maxConcurrent:2,modelPolicyPath:policy,dshBin:resolve('test/fixtures/fake-dsh.mjs')};
after(() => rm(root, { recursive: true, force: true }));
const m = new Manager(settings);
const args={provider:'dsh',model,prompt:'sample',cwd:root};
async function done(x){
 for(let i=0;i<120;i++){
  const r=await m.get(x.task_id);
  if(!['starting','running'].includes(r.status))return r;
  await delay(50);
 }
 throw Error('timeout');
}
await writeFile(policy,JSON.stringify({version:1,enabled:true,models:{dsh:{[model]:true}}}));
test('reject missing policy and unsupported options',async()=>{
 await assert.rejects(new Manager({...settings, modelPolicyPath:join(root,'missing.json')}).start(args),/policy/i);
 for(const opt of [{web:true},{access:'workspace-write'},{model:'unexpected'},{context_mode:'native'},{session_policy:'single-use'},{capabilities:['shell']}])await assert.rejects(m.start({...args,...opt}));
});
test('DSH new, resumed and mismatched sessions',async()=>{
 const a=await done(await m.start(args));
 assert.equal(a.status,'completed',a.error);
 const b=await done(await m.continue({task_id:a.task_id,prompt:'second'}));
 assert.equal(b.status,'completed',b.error);
 assert.equal(a.session_id,b.session_id);
 assert.equal((await m.store.read(b.task_id)).result,'continued');
 const c=await done(await m.continue({task_id:b.task_id,prompt:'MISMATCH'}));
 assert.equal(c.status,'failed');
});
test('exclude reasoning and partial output',()=>{
 for(const type of ['thinking','text','unknown'])assert.deepEqual(parse({type,text:'private'}),{});
 assert.ok(parse({type:'final',sessionId:'bad'}).error);
});
test('attach an approved native DSH session and reject a bare UUID', async () => {
  const id = 'session-23bb63af-33e6-45da-b13d-418b232f6a90';
  let approvals = 0;
  m.approveAttach = async target => {
    approvals++;
    assert.equal(target.id, id);
  };
  await assert.rejects(m.start({ ...args, resume_session_id: id.slice(8) }), /matching/);
  const result = await done(await m.start({ ...args, resume_session_id: id }));
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.session_id, id);
  assert.equal(approvals, 1);
  const next = await done(await m.continue({ task_id:result.task_id, prompt:'follow up' }));
  assert.equal(next.status, 'completed', next.error);
  assert.equal(next.session_id, id);
  assert.equal(approvals, 1);
});
test('DSH attachment keeps the answer when only the final event confirms the ID', async () => {
  const id = 'session-2f593a29-70bd-46a1-9cdc-0eba0123ebb1';
  const manager = new Manager(settings);
  manager.approveAttach = async t => assert.equal(t.id, id);
  const s = await done(await manager.start({ ...args, prompt:'LATE_SESSION_FIXTURE', resume_session_id:id }));
  assert.equal(s.status, 'completed', s.error);
  assert.equal(s.session_id, id);
  assert.equal(s.result, 'continued');
});
test('report last step only and omit tool payloads', () => {
  const u = parse({ type: 'status', phase: 'step_end', usage: { inputTokens: 19, outputTokens: 5 } });
  assert.equal(u.usageReports[0].scope, 'last_reported_step');
  assert.equal(u.usageReports[0].input_tokens, 19);
  assert.equal(u.usageReports[0].input_basis, 'unknown');
  for (const type of ['tool_call', 'tool_result']) {
    const e = parse({ type, callId: 'a', tool: 'read', input: 'SENSITIVE', result: 'SENSITIVE' });
    assert.equal(e.tools[0].id, 'a');
    assert.ok(!JSON.stringify(e).includes('SENSITIVE'));
  }
});
test('DSH rejects a failed terminal event despite a zero exit code', async () => {
  const task = await done(await m.start({ ...args, prompt: 'FAIL_NATIVE' }));
  assert.equal(task.status, 'failed');
  assert.notEqual(task.result, 'partial');
});

test('DSH keeps the entire long answer and supports cancellation', async () => {
  const task = await done(await m.start({ ...args, prompt: 'LONG_OUTPUT' }));
  assert.equal((await m.store.read(task.task_id)).result, 'x'.repeat(64000) + 'END');
  const pending = await m.start({ ...args, prompt: 'WAIT_FOR_CANCEL' });
  await m.cancel(pending.task_id);
  assert.equal((await done(pending)).status, 'cancelled');
});

test('DSH rejects a disabled model before launch', async () => {
  const path = join(root, 'disabled.json');
  await writeFile(path, JSON.stringify({ version: 1, enabled: true, models: { dsh: { [model]: false } } }));
  await assert.rejects(new Manager({ ...settings, modelPolicyPath: path }).start(args), /denied|disabled|allowed/i);
});

test('missing credentials produce actionable diagnostics without copying native messages', () => {
  for (const field of ['failure', 'error']) {
    const reason = { kind: 'error', [field]: { code: 'MISSING_CREDENTIAL', message: 'PRIVATE' } };
    const result = parse({ type: 'final', sessionId: 'session-23bb63af-33e6-45da-b13d-418b232f6a90', reason });
    assert.match(result.error, /deepseek-official/);
    assert.doesNotMatch(result.error, /PRIVATE/);
  }
});
