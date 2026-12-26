import './fixtures/chinese-ui.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdtemp, readFile, readdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Store } from '../.test-dist/store.js';
import { cleanup } from '../.test-dist/history.js';
import { Manager } from '../.test-dist/manager.js';
import { settingsFromEnv } from '../.test-dist/settings.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(),'aic-local-history-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return new Store(join(root,'state'),join(root,'human'));
}
function task(extra = {}) {
  const id=randomUUID();
  return {id,rootId:id,round:1,status:'completed',provider:'codex',createdAt:new Date().toISOString(),
    prompt:'sensitive question',result:'sensitive answer',...extra};
}

test('host scope isolates IDs, workers, readable copies and exports without moving default history',async t=>{
  const base=await isolated(t);
  const root=join(base.dir,'..');
  const env={AI_COLLAB_STATE_DIR:base.dir,AI_COLLAB_CONVERSATIONS_DIR:base.records.dir,
    AI_COLLAB_CODEX_BIN:resolve('test/fixtures/fake-provider.mjs'),AI_COLLAB_MODEL_POLICY_FILE:await fixturePolicy(resolve(root))};
  for(const k of [...Object.keys(env),'AI_COLLAB_HISTORY_SCOPE']) {
    const old=process.env[k];
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  Object.assign(process.env,env);
  delete process.env.AI_COLLAB_HISTORY_SCOPE;
  const common=settingsFromEnv();
  assert.equal(common.stateDir,base.dir);
  assert.equal(common.conversationsDir,base.records.dir);
  const existing=task();
  await base.write(existing);
  const original=await readFile(base.records.path(existing));
  for(const invalid of ['', '../bad','../','A','a/b','a'.repeat(49)]) {
    process.env.AI_COLLAB_HISTORY_SCOPE=invalid;
    assert.throws(()=>settingsFromEnv(),/HISTORY_SCOPE/);
  }
  process.env.AI_COLLAB_HISTORY_SCOPE='work';
  const work=new Manager(settingsFromEnv());
  const first=await work.start({provider:'codex',cwd:base.dir,model:'fixture-model',prompt:'work',inherit_model_config:false});
  const done=await work.get(first.task_id,undefined,undefined,0,true,undefined,undefined,{untilDone:true});
  assert.equal(done.result,'fixture:work');
  assert.ok(done.record_path.startsWith(work.store.records.dir));
  assert.match(await readFile(done.record_path,'utf8'),/fixture:work/);
  assert.equal((await new Manager(settingsFromEnv()).get(first.task_id)).result,done.result);
  assert.equal(JSON.parse(execFileSync(process.execPath,['scripts/export-records.mjs'])).turns,1);
  process.env.AI_COLLAB_HISTORY_SCOPE='personal';
  const other=new Manager(settingsFromEnv());
  assert.deepEqual((await other.get()).tasks,[]);
  await assert.rejects(other.get(first.task_id), /not found/);
  await assert.rejects(other.continue({task_id:first.task_id,prompt:'no'}), /not found/);
  await assert.rejects(work.get(existing.id), /not found/);
  assert.deepEqual(await readFile(base.records.path(existing)),original);
  assert.equal((await new Manager(common).get()).tasks.length,1);
});

test('cleanup previews one chain without material, rejects stale confirmations and preserves adjacent sessions',async t=>{
  const store=await isolated(t);
  const first=task({prompt:'x'.repeat(9500)}),other=task();
  await store.init();
  await store.write(first,'create');
  await store.write(other,'create');
  const original=await readFile(store.records.path(other));
  const old=await cleanup(store,first.id);
  const second=task({rootId:first.id,parentId:first.id,round:2,privateTurn:true});
  await store.write(second,'create');
  first.continuedBy=second.id;
  await store.write(first,'links');
  await writeFile(join(store.path(first.id),'tools.bin'),'private tool data');
  await assert.rejects(cleanup(store,first.id,'--delete',old.confirmation),/stale/);
  await assert.rejects(cleanup(store,second.id),/belong/);
  const preview=await cleanup(store,first.id);
  assert.equal(preview.turns,2);
  assert.equal(preview.private_turns,1);
  assert.doesNotMatch(JSON.stringify(preview),/sensitive|private tool/);
  assert.equal((await store.read(second.id)).result,second.result);
  const result=await cleanup(store,first.id,'--delete',preview.confirmation);
  assert.equal(result.action,'deleted');
  for(const row of [first,second]) {
    await assert.rejects(store.read(row.id),/not found/);
    await assert.rejects(readFile(store.records.path(row)),{code:'ENOENT'});
    await assert.rejects(store.inventory(0,row.id),/already reserved/);
  }
  const index=await readFile(join(store.records.dir,'README.md'),'utf8');
  assert.ok(!index.includes(first.id) && index.includes(other.id));
  assert.deepEqual(await readFile(store.records.path(other)),original);
  for(const dir of [store.dir,store.records.dir])assert.ok(!(await readdir(dir)).some(name=>name.startsWith('.removed')));
});

test('cleanup blocks active and held turns, pending notices, unknown files, links and broken chains',async t=>{
  const store=await isolated(t);
  const row=task({status:'running'});
  await store.write(row);
  await assert.rejects(cleanup(store,row.id),/Active/);
  row.status='completed';
  await store.write(row);
  await store.setControl(row.id,'take');
  await assert.rejects(cleanup(store,row.id),/接管/);
  await store.setControl(row.id,'release');
  await store.write({...row,notice:'pending'},'links');
  await assert.rejects(cleanup(store,row.id),/pending/);
  await store.write({...row,continuedBy:row.id},'links');
  await assert.rejects(cleanup(store,row.id),/chain/);
  await store.write(row,'links');
  const local=join(store.path(row.id),'my-file');
  await writeFile(local,'unrelated');
  await assert.rejects(cleanup(store,row.id),/Unexpected/);
  await rm(local);
  const link=join(store.path(row.id),'tools.bin');
  await symlink(store.records.path(row),link);
  await assert.rejects(cleanup(store,row.id),/Unexpected/);
  await rm(link);
  const preview=await cleanup(store,row.id);
  const result=await cleanup(store,row.id,'--archive',preview.confirmation);
  assert.equal(result.locations.length,2);
  assert.equal(JSON.parse(await readFile(join(result.locations[0],row.id,'task.json'))).id,row.id);
  assert.ok((await readdir(join(result.locations[1],row.id))).includes('README.md'));
  await assert.rejects(store.read(row.id),/not found/);
});

test('failed index update rolls back both sets of files and never follows external links',async t=>{
  const store=await isolated(t);
  const row=task();
  await store.write(row);
  const preview=await cleanup(store,row.id);
  const index=join(store.records.dir,'README.md');
  await rm(index);
  await symlink(store.records.path(row),index);
  await assert.rejects(cleanup(store,row.id,'--delete',preview.confirmation),/Invalid conversation index/);
  assert.equal((await store.read(row.id)).result,row.result);
  assert.match(await readFile(index,'utf8'),/sensitive answer/);
});
