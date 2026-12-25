import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile, appendFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Store } from '../.test-dist/store.js';
import { restoreTools } from '../.test-dist/task-details.js';
import { inspectTurn } from '../.test-dist/view-data.js';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'aic-details-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store = new Store(root);
  const id = randomUUID();
  const task = {id,rootId:id,round:1,provider:'claude',status:'starting',createdAt:new Date().toISOString(),
    prompt:'问题💬'.repeat(3000),context:'x'.repeat(100000),captureDetails:true};
  await store.write(task,'create');
  task.status='running';
  task.trace={source:'captured',toolsRecorded:true,injection:'注入',tools:[]};
  return {task,store,dir:store.path(id)};
}

test('progress appends only new tool bodies and reconstructs snapshots, terminal results and exports',async t=>{
  const {task,store,dir}=await setup(t);
  const file=join(dir,'tools.bin'), main=join(dir,'task.json');
  const size=async path=>(await stat(path)).size;
  const material=await stat(join(dir,'material.json'));
  assert.equal(material.mode & 0o777,0o600);
  let oldBytes=0, bytes=material.size;
  for (let i=0;i<12;i++) {
    const event={id:String(i),name:'Read',atMs:i,status:'completed',
      input:JSON.stringify({file_path:'file-'+i,extra:'字'.repeat(520)}),output:'🪐'.repeat(8192)};
    task.trace.tools.push(event);
    oldBytes+=Buffer.byteLength(JSON.stringify(task,null,2)+'\n');
    await store.write(task);
    bytes+=await size(main);
    const snapshot=await store.read(task.id);
    assert.equal(snapshot.trace.tools.at(-1).output,undefined);
    await restoreTools(dir,snapshot);
    assert.deepEqual(snapshot.trace,task.trace);
    assert.deepEqual(inspectTurn(snapshot,'request'),inspectTurn(task,'request'));
    assert.deepEqual(inspectTurn(snapshot,'files'),inspectTurn(task,'files'));
  }
  const before=await size(file);
  bytes+=before;
  t.diagnostic('12 progress writes: '+oldBytes+' B inline vs '+bytes+' B including first material and payloads');
  assert.ok(bytes<oldBytes/3);
  assert.equal((await stat(file)).mode & 0o777,0o600);
  const old=await store.read(task.id);
  task.trace.tools[0].output='revised'.repeat(400);
  task.result='全文'.repeat(90000);
  task.status='completed';
  await store.write(task);
  assert.equal(await size(file),before);
  assert.equal((await stat(join(dir,'material.json'))).ino,material.ino);
  await restoreTools(dir,old);
  assert.equal(old.trace.tools[0].output,'🪐'.repeat(8192));
  const reopened=new Store(store.dir);
  const linked=await reopened.read(task.id);
  linked.continuedBy=randomUUID();
  await reopened.write(linked,'links');
  await appendFile(file,'partial uncommitted suffix');
  const final=await reopened.read(task.id);
  await restoreTools(dir,final);
  assert.deepEqual(final.trace,task.trace);
  assert.equal(final.result,task.result);
  await rm(store.records.dir,{recursive:true});
  execFileSync(process.execPath,['scripts/export-records.mjs'],{env:{...process.env,
    AI_COLLAB_STATE_DIR:store.dir,AI_COLLAB_CONVERSATIONS_DIR:store.records.dir}});
  const text=await readFile(store.records.path(task),'utf8');
  for (const field of ['prompt','context','result']) assert.ok(text.includes(task[field]));
  await writeFile(file,'cut');
  await assert.rejects(restoreTools(dir,await reopened.read(task.id)),/Invalid tool payload/);
  assert.equal((await reopened.read(task.id)).result,task.result);
});

test('failed detail append falls back to full inline data and never replaces a preexisting file',async t=>{
  const {task,store,dir}=await setup(t);
  const file=join(dir,'tools.bin');
  await writeFile(file,'untouched');
  task.trace.tools.push({name:'Read',status:'running',id:'1',atMs:1,input:'a'.repeat(1000)});
  await store.write(task);
  task.trace.tools[0].output='b'.repeat(16000);
  await store.write(task);
  assert.deepEqual((await store.read(task.id)).trace,task.trace);
  assert.equal(await readFile(file,'utf8'),'untouched');
});
