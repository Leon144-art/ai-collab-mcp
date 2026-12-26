import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,chmod,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Manager} from '../.test-dist/manager.js';
import {attachmentMessage} from '../.test-dist/attach.js';
import {fixturePolicy} from './fixtures/model-policy.mjs';
const bin=fileURLToPath(new URL('./fixtures/fake-provider.mjs',import.meta.url));
await chmod(bin,0o755);
async function setup(provider='codex'){
 const root=await mkdtemp(join(tmpdir(),'attach-mock-'));
 const m=new Manager({stateDir:join(root,'state'),conversationsDir:join(root,'records'),modelPolicyPath:await fixturePolicy(root),maxConcurrent:2,codexBin:bin,antigravityBin:bin,claudeBin:bin});
 const args={provider,cwd:root,prompt:'fixture',resume_session_id:randomUUID(),model:'fixture-model',inherit_model_config:false};
 m.approveAttach=async t=>{assert.equal(t.id,args.resume_session_id);assert.equal(t.provider,provider)};
 return {args,m};
}
async function finish(m,s){
 for(let i=0;i<100;i++){
  const t=await m.get(s.task_id);
  if(!['starting','running'].includes(t.status))return t;
  await delay(50);
 }
 throw Error('timeout');
}
for(const provider of ['codex','antigravity'])test(provider+' resume then continue',async()=>{
 const {args,m}=await setup(provider);
 const s=await finish(m,await m.start(args));
 assert.equal(s.status,'completed',s.error);
 assert.equal(s.session_id,args.resume_session_id);
 assert.equal(s.history_mode,'resumed');
 await assert.rejects(m.start(args),/already managed/);
 const f=await finish(m,await m.continue({task_id:s.task_id,prompt:'again'}));
 assert.equal(f.session_id,s.session_id);
 assert.equal(f.status,'completed',f.error);
});
test('cancel, invalid ID, wrong model, unsafe flags and unsupported provider',async()=>{
 const {args,m}=await setup();
 let asked=0;
 m.approveAttach=async()=>{asked++;throw Error('denied by user')};
 for(const extra of [{resume_session_id:'--last'},{provider:'claude'},{access:'workspace-write'},{model:'blocked'},{context_mode:'native'},{context:'extra'},{session_policy:'single-use'}])
  await assert.rejects(m.start({...args,...extra}));
 assert.equal(asked,0);
 await assert.rejects(m.start(args),/denied by user/);
 assert.equal(asked,1);
});
test('confirmation shows the quoted sender and effective tools sent to the session', async () => {
  const { args, m } = await setup();
  let dialog;
  m.approveAttach = async target => { dialog = attachmentMessage(target); };
  const initiator_model = 'Reviewer "A"';
  const s = await finish(m, await m.start({ ...args, initiator_model, capabilities: ['web_search'] }));
  assert.equal(s.status, 'completed', s.error);
  assert.ok(dialog.includes(JSON.stringify(initiator_model)));
  assert.ok(dialog.includes('web_search'));
  assert.ok(dialog.endsWith(args.prompt));
  assert.ok((await m.store.read(s.task_id)).trace.injection.includes(JSON.stringify(initiator_model)));
});
for(const prompt of ['CHANGED_SESSION_FIXTURE','MISSING_SESSION_FIXTURE'])test(prompt,async()=>{
 const {args,m}=await setup();
 let approvals=0;
 m.approveAttach=async()=>{approvals++};
 const s=await finish(m,await m.start({...args,prompt}));
 assert.equal(s.status,'failed');
 assert.equal(s.output_total_chars,0);
 assert.equal((await m.store.read(s.task_id)).result,undefined);
 await assert.rejects(m.continue({task_id:s.task_id,prompt:'again'}));
 const retry=await finish(m,await m.start(args));
 assert.equal(approvals,2);
 assert.equal(retry.status,'completed',retry.error);
 assert.equal(retry.session_id,args.resume_session_id);
});
test('unidentified inline output stays private while running and after exit', async () => {
  const { args, m } = await setup('antigravity');
  const prompt = 'MISSING_SESSION_FIXTURE INLINE_STREAM_FIXTURE CONTROLLED_EXIT_FIXTURE';
  const s = await m.start({ ...args, prompt }, 'inline');
  try {
    const ready = join(args.cwd, 'provider.pid');
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(50);
    assert.ok(existsSync(ready));
    const task = await m.store.read(s.task_id);
    assert.equal(task.status, 'running');
    assert.equal(task.preview, undefined);
    assert.equal(task.trace, undefined);
    await assert.rejects(m.start(args), /already managed/);
  } finally {
    await writeFile(join(args.cwd, 'exit-provider'), '');
  }
  const done = await finish(m, s);
  assert.equal(done.status, 'failed');
  assert.equal(done.output_total_chars, 0);
  assert.equal((await m.store.read(s.task_id)).trace, undefined);
});
test('ordinary starts stay new',async()=>{
 const {args,m}=await setup();
 m.approveAttach=async()=>assert.fail();
 const s=await finish(m,await m.start({...args,resume_session_id:undefined}));
 assert.equal(s.history_mode,'new');
 assert.equal(s.status,'completed');
});
test('abort before admission and competing bindings',async()=>{
 const {args,m}=await setup();
 await assert.rejects(m.start(args,undefined,AbortSignal.abort()),/abort/i);
 const choices=await Promise.allSettled([m.start(args),m.start(args)]);
 assert.equal(choices.filter(x=>x.status==='fulfilled').length,1);
 assert.match(choices.find(x=>x.status==='rejected').reason.message,/already managed/);
 await finish(m,choices.find(x=>x.status==='fulfilled').value);
});
