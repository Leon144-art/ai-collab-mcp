import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { fileActivity } from '../.test-dist/view-data.js';

test('file activity uses structured parameters, retaining failure and uncertainty', () => {
  const activity = fileActivity([
    {name:'Read',input:'{"file_path":"notes/a.md"}',status:'failed',output:'not found'},
    {name:'view_file',input:'{"AbsolutePath":"b.ts"}',status:'running'},
    {name:'file_change',input:'[{"path":"new.txt"},{"path":"other.txt"}]',status:'completed'},
    {name:'command_execution',input:'cat ignored.txt',output:'{"path":"secret"}'},
    {name:'read_file',input:'{"path":"[已隐藏]"}'},
    {name:'read_file',input:'{"path":"cut-off',truncated:true},
    {name:'web_search',input:'{"path":"maybe"}'},
    {name:'write_to_file',input:'{"TargetFile":"out.md"}',status:'reported'},
  ]);
  assert.deepEqual(activity.entries.map(e=>[e.action,e.path,e.status]),[
    ['读取','notes/a.md','failed'], ['读取','b.ts','running'], ['变更','new.txt','completed'],
    ['变更','other.txt','completed'], ['写入','out.md','reported'],
  ]);
  assert.deepEqual(fileActivity(),{entries:[],limited:false});
  assert.equal(fileActivity(Array(129).fill({name:'Read',input:'{"path":"f"}'})).limited,true);
});

// Collect a snapshot up to the SSE checkpoint. Abort the request, not the viewer.
async function snapshot(url, cursor) {
  const response = await fetch(url,{headers:cursor ? {'Last-Event-ID':cursor} : {},signal:AbortSignal.timeout(3000)});
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let data = '';
  try {
    while (!data.includes('event: checkpoint\ndata: {}\n\n')) {
      const {value,done} = await reader.read();
      assert.equal(done,false);
      data += decoder.decode(value,{stream:true});
    }
  } finally { await reader.cancel(); }
  const rows = [...data.matchAll(/event: turn\ndata: (.+)\n/g)].map(m=>JSON.parse(m[1]));
  return {rows, cursor:data.match(/^id: (.+)$/m)[1], bytes:Buffer.byteLength(data)};
}

test('bounded viewer replay, authenticated history, unchanged reconnect and offline updates', {timeout:12000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'aic-history-'));
  const ids = Array.from({length:19},()=>randomUUID());
  const tasks = ids.map((id,i)=>({
    id,rootId:ids[0],round:i+1,parentId:ids[i-1],continuedBy:i<17 ? ids[i+1] : undefined,
    prompt:'question '+(i+1),result:i===9 ? 'x'.repeat(180000) : 'answer '+(i+1),
    context:'c'.repeat(30000),trace:{source:'captured',injection:'rules',toolsRecorded:true},
    provider:'codex',createdAt:new Date().toISOString(),status:'completed',
  }));
  async function save(task) {
    const path=join(dir,task.id);
    await mkdir(path,{recursive:true});
    await writeFile(join(path,'next'),JSON.stringify(task));
    await rename(join(path,'next'),join(path,'task.json'));
  }
  await Promise.all(tasks.map(save));
  const child=spawn(process.execPath,['dist/viewer.js','--interact',ids[17]],{
    env:{...process.env,CODEX_HOME:dir,AI_COLLAB_STATE_DIR:dir},stdio:['ignore','pipe','inherit'],
  });
  t.after(async()=>{
    if (child.exitCode===null && child.signalCode===null) { child.kill(); await once(child,'exit'); }
    await rm(dir,{recursive:true,force:true});
  });
  const [data]=await once(child.stdout,'data');
  const {origin,hash}=new URL(data.toString().trim().split('\n').at(-1));
  const url=origin+'/events/'+hash.slice(1);
  const inspect=(row,part)=>fetch(origin+'/inspect/'+ids[0]+'/'+row.id+'/'+part,
    {headers:{authorization:'Bearer '+hash.slice(1)}});
  const first=await snapshot(url);
  assert.deepEqual(first.rows.map(r=>r.round),[11,12,13,14,15,16,17,18]);
  assert.equal(first.rows[0].preview,'question 1');
  assert.ok(first.bytes < 12000);
  assert.equal((await inspect(tasks[18],'request')).status,404);
  const large=await (await inspect(first.rows[0],'history')).json();
  assert.equal(large.length,1);
  assert.equal(large[0].answer,tasks[9].result);
  const middle=await (await inspect(large[0],'history')).json();
  const start=await (await inspect(middle[0],'history')).json();
  const all=[...start,...middle,...large,...first.rows];
  assert.deepEqual(all.map(r=>r.id),ids.slice(0,18));
  const request=await (await inspect(large[0],'request')).json();
  assert.equal(request.context,tasks[9].context);
  assert.equal(request.input,'question 10\n\nrules\n\n'+request.context);
  const again=await snapshot(url,first.cursor);
  assert.equal(again.rows.length,0);
  assert.ok(again.bytes < 1024);
  t.diagnostic('snapshot '+first.bytes+' B, unchanged '+again.bytes+' B');
  await wait(90);
  await save({...tasks[17],continuedBy:ids[18]});
  await wait(200);
  const changed=await snapshot(url,again.cursor);
  assert.equal(changed.rows.at(-1).id,ids[18]);
  assert.notEqual(changed.cursor,again.cursor);
  const fresh=await snapshot(url);
  assert.deepEqual(changed.rows,fresh.rows);
});

test('opening an early ID checks bounded tail links, repairs old chains and ignores foreign hints', async t => {
  const { Store }=await import('../.test-dist/store.js');
  const dir=await mkdtemp(join(tmpdir(),'aic-tail-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=new Store(dir);
  const ids=Array.from({length:135},()=>randomUUID());
  const rows=ids.map((id,i)=>({id,rootId:ids[0],parentId:ids[i-1],continuedBy:ids[i+1],
    round:i+1,status:'completed',provider:'codex',createdAt:new Date().toISOString(),prompt:'example'}));
  for (let i=0;i<rows.length;i+=12) {
    await Promise.all(rows.slice(i,i+12).map(row=>store.write(row,'links')));
  }
  const hint=join(store.path(ids[0]),'.tail-v1');
  const reads=t.mock.method(store,'readIfPresent');
  const find=async (expected,max)=>{
    reads.mock.resetCalls();
    assert.equal((await store.displayTail(rows[0])).id,ids.at(-1));
    const count=reads.mock.callCount();
    assert.ok(count<=max,expected+' used '+count+' reads');
    t.diagnostic(expected+': '+count+' link reads');
  };
  await find('legacy first open',134);
  assert.equal(await readFile(hint,'utf8'),ids.at(-1));
  await find('reopen',2);
  await store.checkpoint(rows[127]);
  await find('7 turns beyond checkpoint',9);
  const foreign=randomUUID();
  await store.write({...rows.at(-1),id:foreign,rootId:foreign},'links');
  await writeFile(hint,foreign);
  assert.equal((await store.displayTail(rows[0])).id,ids.at(-1));
  assert.equal(await readFile(hint,'utf8'),ids.at(-1));
  await writeFile(hint,'not an ID');
  await find('recovery after corrupt hint',134);
  reads.mock.resetCalls();
  await store.displayTail(rows.at(-1));
  assert.equal(reads.mock.callCount(),0);
});
