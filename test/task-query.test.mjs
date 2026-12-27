import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../.test-dist/store.js';
import { queryTasks } from '../.test-dist/task-query.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'query-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store = new Store(dir);
  const reads = [], read = store.readIfPresent.bind(store);
  store.readIfPresent = (id,material) => {
    assert.equal(material,false);
    reads.push(id);
    return read(id,material);
  };
  store.inventory = store.taskIds = () => assert.fail('unexpected history scan');
  async function put(extra={}) {
    const id = extra.id ?? randomUUID();
    const task = {id,rootId:id,round:1,provider:'codex',status:'completed',sessionName:'Review',
      createdAt:new Date().toISOString(),storedMaterial:true, ...extra};
    await mkdir(store.path(id),{recursive:true});
    await writeFile(join(store.path(id),'task.json'),JSON.stringify(task));
    return task;
  }
  return { store, put, reads, query:args=>queryTasks(store,args,new AbortController().signal) };
}

test('active check reads only launch candidates, rechecks state and never reports an uncertain zero',async t=>{
  const {store,put,reads,query}=await fixture(t);
  const count = () => query({status:'active',count_only:true});
  assert.deepEqual(await count(),{count:0});
  for(let n=0;n<10;n++)await put();
  assert.deepEqual(await count(),{count:null,incomplete:true});
  const a=await put({status:'starting'}), b=await put({status:'running',workerPid:process.pid});
  await new Store(store.dir).recordActive(b.id,[a]);
  assert.deepEqual(await count(),{count:2});
  assert.deepEqual(reads,[b.id,a.id]);
  await put({id:b.id,privateTurn:true,status:'running',workerPid:process.pid});
  await put({id:a.id});
  assert.deepEqual(await count(),{count:1});
  assert.deepEqual(await query({status:'running',fields:['task_id']}),{tasks:[],incomplete:true});
  await put({id:b.id});
  assert.deepEqual(await count(),{count:0});
  await writeFile(join(store.dir,'.active-v1'),'broken');
  assert.deepEqual(await count(),{count:null,incomplete:true});
});

test('bounded conversation search honors renamed titles, checkpoints, cursor and field projection',async t=>{
  const {store,put,reads,query}=await fixture(t);
  const roots=[];
  for(let n=0;n<24;n++) roots.push(await put());
  const last=roots.at(-1);
  await mkdir(store.records.dir);
  await writeFile(join(store.records.dir,'README.md'),roots.map(t=>'- [untrusted]('+t.id+'/README.md)\n').join(''));
  await writeFile(join(store.path(last.id),'.replay-v1.json'),JSON.stringify({title:'Review 实验'}));
  const answer=await put({rootId:last.id,round:2,parentId:last.id,model:'example-2'});
  await put({...last,continuedBy:answer.id});
  const first=await query({title:'实验',model:'Example',fields:['task_id'],limit:1});
  assert.deepEqual(first.tasks,[{task_id:answer.id}]);
  assert.equal(reads.length,2);
  reads.length=0;
  const page=await query({cursor:first.next_cursor,title:'untrusted',fields:['title']});
  assert.equal(reads.length,20);
  assert.ok(page.next_cursor);
  assert.deepEqual(page.tasks,[]);
  assert.deepEqual(await query({cursor:page.next_cursor,count_only:true}),{count:3});
  let prev=answer;
  for(let round=3;round<=12;round++){
    const next=await put({rootId:last.id,round,parentId:prev.id});
    await put({...prev,continuedBy:next.id});
    prev=next;
  }
  reads.length=0;
  const miss=await query({title:'something else',fields:['task_id']});
  assert.equal(miss.incomplete,undefined);
  assert.equal(reads.length,20);
  reads.length=0;
  const stale=await query({limit:1,fields:['task_id']});
  assert.ok(stale.incomplete);
  assert.ok(reads.length<=10);
  await store.checkpoint(prev);
  assert.deepEqual((await query({limit:1,fields:['task_id']})).tasks,[{task_id:prev.id}]);
});
