import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'smol-toml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import source from '../package.json' with { type: 'json' };
import { fixturePolicy } from './fixtures/model-policy.mjs';

test('portable runtime installs cleanly, changes clients and directories without losing history, and disables in place', {timeout:20000}, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(),'collab-portable-')));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const first = join(home,'版本 A $&'), second = join(home,'版本 B');
  const fixture = join(home,'mock.mjs');
  await cp(resolve('test/fixtures/fake-provider.mjs'),fixture);
  const env = { HOME:home, USERPROFILE:home, CODEX_HOME:home, PATH:process.env.PATH, AI_COLLAB_CODEX_BIN:fixture,
    AI_COLLAB_MODEL_POLICY_FILE:join(home,'model-policy.json') };
  const run = (cwd,...args) => execFileSync(process.execPath,args,{env,cwd,encoding:'utf8',stdio:'pipe'});
  const build = resolve('scripts/build.mjs');
  run(home,build,'--portable',first);
  assert.throws(()=>run(home,build,'--portable',first), /EEXIST/);
  const manifest=JSON.parse(await readFile(join(first,'package.json'),'utf8'));
  const nativeAgy = JSON.parse(await readFile(join(first,'mcp_config.json'),'utf8')).mcpServers['ai-collab'];
  const standard = JSON.parse(await readFile(join(first,'mcp.json'),'utf8')).mcpServers['ai-collab'];
  assert.equal(nativeAgy.command, standard.command);
  assert.deepEqual(nativeAgy.args, standard.args);
  assert.equal(nativeAgy.timeoutSeconds, 3660);
  assert.equal(manifest.version,source.version);
  assert.equal(JSON.parse(await readFile(join(first,'plugin.json'),'utf8')).version,source.version);
  assert.equal(manifest.dependencies,undefined);
  assert.equal(manifest.license,'Apache-2.0');
  assert.equal(manifest.author,'Luxuan Sun');
  for (const file of ['LICENSE','NOTICE']) {
    assert.deepEqual(await readFile(join(first,file)),await readFile(resolve(file)));
  }
  const copyright = 'Copyright 2026 ' + manifest.author;
  for (const file of ['NOTICE','README.md','README.zh-CN.md']) {
    assert.ok((await readFile(join(first,file),'utf8')).includes(copyright));
  }
  assert.ok((await readFile(join(first,'dist/THIRD_PARTY_NOTICES.txt'),'utf8')).includes('@modelcontextprotocol/sdk'));
  assert.ok((await readFile(join(first,'README.md'),'utf8')).includes('[简体中文](README.zh-CN.md)'));
  assert.ok((await readFile(join(first,'README.zh-CN.md'),'utf8')).includes('[English](README.md)'));
  assert.deepEqual((await readdir(first)).sort(),['LICENSE','NOTICE','README.md','README.zh-CN.md','dist','examples','mcp.json','mcp_config.json','package.json','plugin.json','scripts']);
  const config = (base,host) => {
    const source=run(home,join(base,'scripts/client-config.mjs'),host);
    const service=host==='codex'?parse(source).mcp_servers['ai-collab']:JSON.parse(source).mcpServers['ai-collab'];
    assert.equal(service.command,process.execPath);
    assert.deepEqual(service.args,[join(base,'dist/server.js')]);
    return service;
  };
  const dsh = JSON.parse(run(home, join(first, 'scripts/client-config.mjs'), 'dsh')).servers['ai-collab'];
  assert.equal(dsh.command, process.execPath);
  assert.deepEqual(dsh.args, [join(first, 'dist/server.js')]);
  const profile = await readFile(join(first, 'dist/dsh-readonly.yml'), 'utf8');
  assert.match(profile, /model: deepseek-flash/);
  assert.match(profile, /id: credentials\s+disabled: false/);
  const use = async (base,host,check) => {
    const { command, args }=config(base,host);
    const client=new Client({name:'clean-stdio',version:'1'});
    try {
      await client.connect(new StdioClientTransport({command,args,cwd:home,env,stderr:'pipe'}));
      assert.equal(client.getServerVersion().version,source.version);
      assert.equal((await client.listTools()).tools.length,9);
      const call=async (name,args,denied=false)=>{
        const res=await client.callTool({name,arguments:args});
        assert.equal(!!res.isError,denied,res.content[0].text);
        return denied ? res.content[0].text : JSON.parse(res.content[0].text);
      };
      await check(call);
    } finally { await client.close(); }
  };
  const start={provider:'codex',model:'fixture-model',cwd:home,prompt:'check',context:'x'.repeat(10000),
    inherit_model_config:false,wait_until_done:true};
  let id;
  await use(first,'codex',async call=>{
    await call('start_task',start,true);
    assert.ok(!(await readdir(home)).includes('model-policy.json'));
    await fixturePolicy(home);
    const result=await call('start_task',start);
    assert.equal(result.status,'completed');
    assert.deepEqual(Object.keys(result).sort(),['result','status','task_id']);
    id=result.task_id;
  });
  const original=id;
  const state=join(home,'.local','state','ai-collab-mcp');
  assert.ok((await readdir(join(state,id))).includes('material.json'));
  assert.ok(!(await readdir(state)).some(name=>name.includes('viewer')));
  // Only the immutable program directory travels to the new location.
  await cp(first,second,{recursive:true});
  await rm(first,{recursive:true});
  await use(second,'claude',async call=>{
    const saved=await call('get_task',{task_id:id});
    assert.equal(saved.status,'completed');
    const next=await call('continue_task',{task_id:id,prompt:'after upgrade',wait_until_done:true});
    assert.equal(next.result,'fixture:after upgrade');
    const info=await call('get_task',{task_id:next.task_id,details:true});
    assert.equal(info.history_mode,'resumed');
    assert.equal(info.round,2);
    id=next.task_id;
  });
  await use(second,'antigravity',async call=>{
    await writeFile(env.AI_COLLAB_MODEL_POLICY_FILE,'{"version":1,"enabled":false,"models":{}}');
    await call('start_task',start,true);
    await call('continue_task',{task_id:id,prompt:'disabled'},true);
    assert.equal((await call('get_task',{task_id:id})).result,'fixture:after upgrade');
  });
  const exported=JSON.parse(run(home,join(second,'scripts/export-records.mjs')));
  assert.equal(exported.turns,2);
  const preview=JSON.parse(run(home,join(second,'scripts/history.mjs'),original));
  assert.equal(preview.turns,2);
  assert.equal(preview.action,'preview');
  assert.equal((await readdir(state)).filter(entry=>/^[a-f0-9-]{36}$/.test(entry)).length,2);
  assert.ok(!(await readdir(second)).some(file=>['.state','node_modules','conversations'].includes(file)));
});
