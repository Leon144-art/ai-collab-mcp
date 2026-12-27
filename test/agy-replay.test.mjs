import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom/worker';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const agy = 'com.google.antigravity/ui';
const apps = 'io.modelcontextprotocol/ui';
const codex = 'codex-mcp-client';
async function connect(t, extensions, child = false, name = 'replay-fixture', editor = false, locale = 'zh-CN') {
  const dir = await mkdtemp(join(tmpdir(), 'collab-replay-'));
  const policy = join(dir, 'model-policy.json');
  const workspace = join(dir, 'workspace');
  const bin = join(dir, 'bin');
  const log = join(dir, 'opened');
  if (editor) {
    await mkdir(bin);
    await writeFile(join(bin, 'code'), '#!/bin/sh\nprintf "%s\\n" "$@" >> "$TEST_OPEN_LOG"\n', { mode: 0o700 });
  }
  const client = new Client({ name, version: '1' }, { capabilities: { extensions } });
  t.after(async () => { await client.close(); await rm(dir, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist/server.js')],
    env: { AI_COLLAB_MODEL_POLICY_FILE: policy, AI_COLLAB_LOCALE: locale, AI_COLLAB_STATE_DIR: dir, AI_COLLAB_HISTORY_SCOPE: 'fixture', AI_COLLAB_CHILD: child ? '1' : '0',
      ...(editor ? { PATH: bin, TEST_OPEN_LOG: log, AI_COLLAB_VSCODE_ROOT: workspace } : {}) } }));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const event = async args => {
    const result = await call('replay_event', args);
    assert.ok(!result.isError, result.content[0].text);
    assert.deepEqual(result.content, [{ type: 'text', text: '已读取协作回看数据。' }]);
    return result._meta.replay;
  };
  return { dir: join(dir, '.scopes', 'scope-fixture'), client, call, event, workspace, log, policy };
}
const globalUI = { [apps]: {}, [agy]: { entrypoints: ['aux_pane', 'global', 'file'] } };

test('other hosts must negotiate a supported entrypoint and workers cannot access replay', async t => {
  for (const capabilities of [{ [apps]: {} }, { [agy]: globalUI[agy] }, { [apps]: {}, [agy]: { entrypoints: ['file'] } }]) {
    const { client } = await connect(t, capabilities);
    assert.ok(!(await client.listTools()).tools.some(tool => /replay|pane_/.test(tool.name)));
    assert.ok(!(await client.listResources()).resources.some(r => r.uri.includes('replay')));
  }
  for (const [extensions, name] of [[globalUI, 'replay-fixture'], [undefined, codex]]) {
    const { call } = await connect(t, extensions, true, name);
    if (extensions) assert.ok((await call('pane_collaboration', {})).isError);
    for (const [tool, args] of [['replay_collaboration', {}], ['replay_event', { action: 'list' }]]) {
      assert.equal((await call(tool, args)).isError, true);
    }
  }
});

async function record(dir, id, extra = {}) {
  await mkdir(join(dir, id), { recursive: true });
  await writeFile(join(dir, id, 'task.json'), JSON.stringify({
    id, rootId: id, round: 1, provider: 'codex', sessionName: '读图记录', model: 'fixture',
    createdAt: '2026-02-04T00:00:00.000Z', status: 'completed', prompt: '提问', result: '**完成**',
    sessionId: 'native-secret', steerKey: 'endpoint-secret', ...extra,
  }));
}
const link = id => '- [untrusted label](' + id + '/README.md)\n';

test('Codex discovers app-only history without extensions and opens public turns from either direction', async t => {
  const { client, dir, call, event } = await connect(t, undefined, false, codex);
  const { tools } = await client.listTools();
  const entry = tools.find(tool => tool.name === 'replay_collaboration');
  assert.ok(!tools.some(tool => tool.name === 'open_file_reference' || tool.name.startsWith('pane_')));
  assert.equal(entry.title, '协作回看');
  assert.deepEqual(entry._meta['openai/ui'], { entrypoints: [{ type: 'global' }] });
  assert.equal(entry._meta[agy], undefined);
  assert.deepEqual(tools.find(tool => tool.name === 'show_collaboration')._meta['openai/ui'],
    { preferredModelDisplayMode: 'inline' });
  assert.equal(tools.filter(tool => !tool._meta?.ui?.visibility?.includes('app')).length, 7);
  for (const tool of [entry, tools.find(tool => tool.name === 'replay_event')]) {
    assert.deepEqual(tool._meta.ui.visibility, ['app']);
    assert.equal(tool.annotations.readOnlyHint, true);
  }
  assert.ok(!(await call(entry.name, {})).isError);
  assert.match((await event({ action: 'list' })).notice, /暂无/);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  await record(dir, ids[0], { provider: 'antigravity', initiatorModel: 'GPT', model: 'Gemini' });
  await record(dir, ids[1], { provider: 'codex', initiatorModel: 'Gemini', model: 'GPT' });
  await record(dir, ids[2], { privateTurn: true, prompt: 'private-secret' });
  await mkdir(join(dir, 'conversations'));
  await writeFile(join(dir, 'conversations', 'README.md'), ids.map(link).join(''));
  const list = await event({ action: 'list' });
  assert.deepEqual(list.items.map(i => i.id), [ids[1], ids[0]]);
  for (const { id, model } of list.items) {
    const { turn, card } = await event({ action: 'open', key: list.key, task: id });
    assert.equal(card.initiator, model === 'GPT' ? 'Gemini' : 'GPT');
    assert.equal(turn.canSend, false);
    assert.equal(turn.permissions, undefined);
    assert.equal(turn.model, model);
    assert.equal(turn.text, '**完成**');
    assert.ok((await call('inline_message', { key: card.key, task: card.task, action: 'send', prompt: 'denied' })).isError);
  }
  assert.ok((await call('replay_event', { action: 'open', key: list.key, task: ids[2] })).isError);
});

test('history defaults work before any conversation and isolate providers, policy and revisions', async t => {
  const {dir,policy,event,call}=await connect(t,undefined,false,codex);
  const {key,items}=await event({action:'list'});
  assert.deepEqual(items,[]);
  const selection={provider:'antigravity',model:'same'};
  const query={action:'model_defaults',key};
  const read=target=>event({...query,selection:target});
  const save=(preference,extra)=>call('replay_manage',{key,action:'save_defaults',preference,...extra});
  const access={version:1,enabled:true,models:{codex:{same:true,hidden:false},
    antigravity:{same:true,second:true},dsh:{fixed:true}}};
  const set=value=>writeFile(policy,JSON.stringify({...access,...value}));
  await set({enabled:false});
  assert.deepEqual((await read()).targets,[]);
  await set({});
  const first=await read();
  assert.deepEqual(first.targets,[{provider:'codex',models:['same']},
    {provider:'antigravity',models:['same','second']},{provider:'dsh',models:['fixed']}]);
  assert.equal(first.nativeShell,true);
  assert.deepEqual(first.defaults.available,['web_search']);
  const bad={provider:'codex',model:'hidden'};
  const fixed={provider:'dsh',model:'fixed'};
  assert.equal((await read(fixed)).defaults,undefined);
  for(const args of [{key:randomUUID()},{selection:bad},{task:randomUUID()}])
    assert.ok((await call('replay_event',{...query,...args})).isError);
  const preference={...selection,defaults:{permission_scope:'session',shell:true,web_fetch:false}};
  for(const change of [bad,fixed,{defaults:{approval_mode:'auto'}},{defaults:{access:'workspace-write'}},
    {defaults:{web_search:true}},{provider:'codex',defaults:{shell:true}}])
    assert.ok((await save({...preference,...change})).isError);
  for(const extra of [{task:randomUUID()},{key:randomUUID()},{action:'archive'}])
    assert.ok((await save(preference,extra)).isError);
  const response=await save(preference);
  assert.ok(!response.isError);
  assert.ok(!JSON.stringify(response.content).includes('shell'));
  const {id}=response._meta.replay.defaults;
  assert.ok((await save(preference)).isError);
  const current=await read(selection);
  assert.equal(current.targets,undefined);
  assert.equal(current.defaults.scope,'session');
  assert.deepEqual(current.defaults.tools,['shell']);
  assert.deepEqual((await read()).defaults,first.defaults);
  assert.equal((await read({...selection,model:'second'})).defaults.id,undefined);
  assert.equal((await readdir(join(dir,'.model-defaults-v1'))).length,1);
  await set({limits:{global:{shell:false}}});
  assert.deepEqual((await read(selection)).defaults.available,['web_fetch']);
  assert.ok((await save({...preference,draft_id:id})).isError);
  await set({enabled:false});
  assert.ok((await save({...preference,draft_id:id})).isError);
  assert.ok((await call('replay_event',{...query,selection})).isError);
  await set({});
  assert.equal((await read(selection)).defaults.id,id);
});

test('opt-in editor only opens existing cited files inside the public turn workspace', { skip: process.platform === 'win32' }, async t => {
  const { dir, call, event, workspace, log, client } = await connect(t, undefined, false, codex, true);
  const tool = (await client.listTools()).tools.find(tool => tool.name === 'open_file_reference');
  assert.deepEqual(tool._meta.ui.visibility, ['app']);
  const task = randomUUID(), other = randomUUID(), cwd = join(workspace, 'project');
  await mkdir(cwd, { recursive: true });
  const file = join(cwd, 'Icon demo.cpp');
  await writeFile(file, 'example');
  await writeFile(join(cwd, 'uncited.cpp'), '');
  await writeFile(join(workspace, 'outside.cpp'), '');
  await symlink(join(workspace, 'outside.cpp'), join(cwd, 'alias.cpp'));
  const href = 'Icon%20demo.cpp#L324C5';
  const result = '[file](' + href + ') [a](alias.cpp) [b](../outside.cpp) [c](missing.cpp) [d](file://host/remote.cpp)';
  await record(dir, task, { cwd, result });
  await record(dir, other, { cwd, result });
  const { card } = await event({ action: 'open', task, key: (await event({ action: 'list' })).key });
  assert.equal(card.editor, 'vscode');
  const open = overrides => call(tool.name, { key:card.key, task, replay:true, href, ...overrides });
  for (const bad of ['uncited.cpp','Icon%20demo.cpp','alias.cpp','../outside.cpp','missing.cpp','file://host/remote.cpp']) {
    assert.ok((await open({ href:bad })).isError, bad);
  }
  assert.ok((await open({ task:other })).isError);
  assert.ok((await open({ replay:false })).isError);
  assert.ok(!(await open({})).isError);
  const live = (await call('show_collaboration', { task_id:task }))._meta.card;
  assert.ok(!(await open({ key:live.key, replay:false })).isError);
  for (const flags of [{ privateTurn:true }, { status:'running' }, { cwd:join(workspace,'..') }]) {
    await record(dir, task, { cwd, result, ...flags });
    assert.ok((await open({})).isError);
  }
  assert.equal(await readFile(log, 'utf8'), ('--goto\n' + await realpath(file) + ':324:5\n').repeat(2));
});

test('replay scans only recent candidates, respects scope and isolates private content and writable cards', async t => {
  const { client, dir, call, event } = await connect(t, globalUI);
  const tools = (await client.listTools()).tools;
  const entry = tools.find(tool => tool.name === 'replay_collaboration');
  assert.equal(entry._meta['openai/ui'], undefined);
  assert.deepEqual(entry._meta[agy].entrypoints, [{ type: 'global', title: '协作回看' }]);
  assert.equal(tools.find(tool => tool.name === 'show_collaboration')._meta[agy], undefined);
  for (const tool of [entry, tools.find(tool => tool.name === 'replay_event')]) {
    assert.deepEqual(tool._meta.ui.visibility, ['app']);
    assert.equal(tool.annotations.readOnlyHint, true);
  }
  assert.ok(!(await call(entry.name, {})).isError);
  assert.ok((await call(entry.name, { allow_input: true })).isError);
  assert.match((await event({ action: 'list' })).notice, /暂无/);
  const records = join(dir, 'conversations'), index = join(records, 'README.md');
  await mkdir(index, { recursive: true });
  assert.match((await event({ action: 'list' })).notice, /无法读取/);
  await rm(index, { recursive: true });
  const ids = Array.from({ length: 10 }, () => randomUUID());
  const [root] = ids, other = randomUUID(), outside = randomUUID();
  for (const [i, id] of ids.entries()) {
    await record(dir, id, { rootId: root, round: i + 1, parentId: ids[i-1], continuedBy: ids[i+1],
      ...(i === 8 ? { privateTurn: true, prompt: 'private-secret', result: 'private-secret', sessionName: 'private-secret',
        interjections: [{ source: 'user', prompt: 'private-secret' }] } : {}),
      ...(i === 9 ? { result: 'x'.repeat(8192) + 'final' } : {}) });
  }
  await record(dir, other);
  await record(resolve(dir, '../..'), outside);
  await writeFile(index, link(other) + 'x'.repeat(33000) + '\n' + link(outside) + link(ids[8]) + link(root));
  const list = await event({ action: 'list' });
  assert.deepEqual(list.items.map(item => item.id), [root]);
  assert.doesNotMatch(JSON.stringify(list), /untrusted|secret|提问/);
  assert.match(list.notice, /不可用/);
  const open = { action: 'open', key: list.key, task: root };
  for (const args of [{ ...open, task: ids[8] }, { ...open, task: outside }, { ...open, key: randomUUID() }]) {
    assert.ok((await call('replay_event', args)).isError);
  }
  const { card, turn } = await event(open);
  assert.equal(turn.id, ids[9]);
  assert.equal(turn.canSend, false);
  assert.equal(turn.permissions, undefined);
  assert.doesNotMatch(JSON.stringify(turn), /secret/);
  assert.ok(!(await readdir(join(dir, root))).includes('.tail-v1'));
  const binding = { key: card.key, task: card.task };
  const { turns } = await event({ ...binding, action: 'earlier' });
  assert.equal(turns.length, 4);
  assert.equal(turns[0].prompt, '私聊内容已隐藏');
  assert.doesNotMatch(JSON.stringify(turns), /secret/);
  assert.equal((await event({ ...binding, action: 'more', offset: 8192 })).text, 'final');
  for (const args of [{ action: 'request', task: ids[8] }, { action: 'runtime', task: other }, { action: 'sync' },
    { action: 'earlier', revision: 'poll' }, { action: 'send', prompt: 'denied' }, { action: 'clear' }, { action: 'withdraw' }]) {
    assert.ok((await call('replay_event', { ...binding, ...args })).isError);
  }
  assert.ok((await call('inline_event', { ...binding, action: 'sync' })).isError);
  assert.ok((await call('inline_message', { ...binding, action: 'send', prompt: 'denied' })).isError);
  const live = (await call('show_collaboration', { task_id: ids[9] }))._meta.card;
  const active = await call('inline_event', { key: live.key, task: live.task, action: 'sync' });
  assert.equal(JSON.parse(active.content[0].text).canSend, true);
  assert.ok((await call('replay_event', { key: live.key, task: live.task, action: 'earlier' })).isError);
  for (let i = 0; i < 33; i++) await event({ ...open, task: other });
  assert.ok(!(await call('inline_event', { key: live.key, task: live.task, action: 'runtime' })).isError);
  await writeFile(index, link(root) + Array.from({ length: 20 }, () => link(randomUUID())).join(''));
  assert.deepEqual((await event({ action: 'list' })).items, []);
});

for (const lang of ['zh-CN', 'en']) test(`standalone iframe renders the selected record, ignores card notifications and stays idle (${lang})`, async t => {
  const { client, dir, call, policy } = await connect(t, globalUI, false, 'replay-fixture', false, lang);
  await writeFile(policy,JSON.stringify({version:1,enabled:true,models:{codex:{alpha:true,beta:true},claude:{gamma:true}}}));
  const root = randomUUID();
  await record(dir, root, { sessionName: '<b>标题</b>', result: '**完成**，频率 $f_{N/4}$ 与 `$x$`', interjections: [{ source: 'card', prompt: '补充要求' }] });
  await mkdir(join(dir, 'conversations'));
  await writeFile(join(dir, 'conversations', 'README.md'), link(root));
  const { tools } = await client.listTools();
  const replay = tools.find(tool => tool.name === 'replay_collaboration');
  const show = tools.find(tool => tool.name === 'show_collaboration');
  assert.equal(replay.title, lang === 'en' ? 'Collaboration history' : '协作回看');
  assert.equal(replay._meta[agy].entrypoints[0].title, replay.title);
  assert.equal(show.title, lang === 'en' ? 'Collaboration' : '协作对话');
  const uri = replay._meta.ui.resourceUri;
  const card = (await client.readResource({ uri: show._meta.ui.resourceUri })).contents[0].text;
  assert.match(card,/permission_scope/);
  assert.ok(card.includes('<html lang="' + lang + '">'));
  assert.ok(card.includes(lang === 'en' ? 'Add a note or correction' : '补充或纠正本次讨论'));
  const resource = (await client.readResource({ uri })).contents[0];
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.text,/save_defaults/);
  assert.doesNotMatch(resource.text,/approval_mode|read_paths/);
  const { document, Event } = parseHTML(resource.text);
  assert.equal(document.documentElement.lang, lang);
  assert.equal(document.querySelector('#library h1').textContent, replay.title);
  // linkedom does not expose compatMode. Only simulate standards mode for HTML5 documents.
  assert.equal(document.doctype?.name, 'html');
  Object.defineProperty(document, 'compatMode', { value: 'CSS1Compat' });
  const sent = [], timers = new Map();
  let receive, timer = 0;
  const parent = { postMessage(message) { sent.push(JSON.parse(JSON.stringify(message))); } };
  const deliver = data => receive({ source: parent, data: { jsonrpc: '2.0', ...data } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const answer = async action => {
    const msg = sent.shift();
    assert.equal(msg.method, 'tools/call');
    assert.equal(msg.params.name, action==='save_defaults'?'replay_manage':'replay_event');
    assert.equal(msg.params.arguments.action, action);
    deliver({ id: msg.id, result: await call(msg.params.name, msg.params.arguments) });
    await flush();
  };
  runInNewContext(document.querySelector('script').textContent, {
    document, parent, innerWidth:390,innerHeight:640,removeEventListener(){},
    addEventListener(type, fn) { if (type === 'message') receive = fn; },
    setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
  });
  const init = sent.shift();
  assert.equal(init.method, 'ui/initialize');
  deliver({ id: init.id, result: { hostCapabilities: {} } });
  await flush();
  assert.equal(sent.shift().method, 'ui/notifications/initialized');
  await answer('list');
  const projects = document.querySelector('#folders [data-section=projects]');
  projects.click();
  await flush();
  assert.equal(document.querySelectorAll('#recent .project').length,1);
  const filter=document.querySelector('#lookup-id');
  filter.value='FiXtUrE';filter.oninput();
  assert.equal(document.querySelectorAll('.history-row').length,1);
  filter.value='missing';filter.oninput();
  assert.equal(document.querySelectorAll('.history-row').length,0);
  filter.value='';filter.oninput();
  const toggle=document.querySelector('.project-toggle');
  toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'),'false');
  assert.equal(document.querySelector('.project-body').hidden,true);
  toggle.click();
  assert.equal(document.querySelector('.project-body').inert,false);
  document.querySelector('#collapse-projects').click();
  assert.equal(document.querySelectorAll('.history-row').length,0);
  document.querySelector('#collapse-projects').click();
  assert.equal(document.querySelector('.project-toggle'),toggle);
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  assert.equal(document.querySelectorAll('.history-row').length,1);
  document.querySelector('#folders [data-section=recent]').click();
  await flush();
  assert.deepEqual(sent,[]);
  const settings = document.querySelector('#library-title #palette');
  settings.click();
  const find=selector=>document.querySelector(selector);
  assert.equal(find('#library #tones').hidden, false);
  assert.deepEqual(sent,[]);
  find('#model-tab').click();
  await answer('model_defaults');
  const pick=(id,i)=>{
    const trigger=find(id);
    trigger.getBoundingClientRect=()=>({top:80,bottom:115,right:295});
    trigger.click();
    find('#tones #pick-menu').children[i].click();
    assert.equal(find('#tones').hidden,false);
  };
  pick('#default-model',1);
  assert.equal(sent[0].params.arguments.selection.model,'beta');
  await answer('model_defaults');
  pick('#default-platform',1);
  await answer('model_defaults');
  assert.equal(find('#default-model').title,'gamma');
  find('#model-settings .scope-options').lastElementChild.click();
  assert.ok(find('#default-model').disabled);
  find('#model-settings .revert').click();
  assert.equal(find('#default-model').disabled,false);
  find('#model-settings .scope-options').lastElementChild.click();
  find('#model-settings .save-row').lastElementChild.click();
  assert.equal(sent[0].params.arguments.preference.defaults.permission_scope,'session');
  await answer('save_defaults');
  assert.equal(find('#model-settings .save-row span').textContent,lang==='en'?'Saved':'已保存');
  settings.click();
  assert.equal(find('#model-settings').childElementCount,0);
  assert.deepEqual(sent,[]);
  const lookup = document.getElementById('lookup-id');
  lookup.value = 'draft';
  deliver({ method: 'ui/notifications/tool-result', params: { _meta: { card: { key: randomUUID(), task: root } } } });
  const button = document.querySelector('#recent button');
  assert.equal(button.querySelector('span').textContent, '<b>标题</b>');
  assert.equal(button.querySelector('b, strong'), null);
  button.click();
  assert.equal(document.querySelector('#reader-status').textContent, '');
  assert.equal(document.getElementById('library').getAttribute('aria-busy'), 'true');
  await answer('open');
  assert.equal(lookup.value, 'draft');
  button.click(); // Already selected. Only explicit refresh should re-read it.
  assert.equal(button.getAttribute('aria-current'), 'true');
  assert.equal(document.querySelector('#turns .body strong').textContent, '完成');
  assert.ok(document.querySelector('#turns .body math msub'));
  assert.equal(document.querySelector('#turns .body code').textContent, '$x$');
  assert.match(document.querySelector('#turns').textContent, lang === 'en' ? /Card interjection.*补充要求/ : /卡片插话.*补充要求/);
  assert.equal(document.querySelector('#editor').inert, true);
  // Closing a pending inspector must cancel the loading hint and ignore late data.
  const requestButton=document.querySelector('#turns .inspect button');
  const panel=document.querySelector('#turns .panel');
  requestButton.click();
  assert.equal(panel.hidden,true);
  requestButton.click();
  await answer('request');
  assert.equal(panel.hidden,true);
  assert.equal(panel.hasAttribute('aria-busy'),false);
  requestButton.click();
  await answer('request');
  assert.equal(panel.hidden,false);
  assert.equal(panel.inert,false);
  requestButton.click();
  assert.equal(panel.hidden,true);
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(sent.length, 0);
  assert.equal(timers.size, 0);
  // A late history page must not block a newly opened record or leak errors into it.
  const openWithPrevious = async () => {
    document.getElementById('refresh').click();
    const { id, params } = sent.shift();
    assert.equal(params.arguments.action, 'open');
    const result = await call(params.name, params.arguments);
    result._meta.replay.turn.previous = randomUUID();
    deliver({ id, result });
    await flush();
    const page = sent.shift();
    assert.equal(page.params.arguments.action, 'earlier');
    return page.id;
  };
  const stale = await openWithPrevious(), pending = await openWithPrevious();
  deliver({ id: stale, result: { isError: true, content: [{ text: 'expired' }] } });
  await flush();
  assert.equal(document.getElementById('note').textContent, '');
  assert.equal(document.getElementById('earlier').disabled, true);
  deliver({ id: pending, result: { _meta: { replay: { turns: [] } } } });
  await flush();
  assert.equal(document.getElementById('earlier').disabled, false);
  const tab = section => document.querySelector('#folders [data-section=' + section + ']');
  for (const section of ['archived', 'recent', 'trash']) tab(section).click();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.arguments.section, 'archived');
  await answer('list');
  assert.equal(tab('recent').getAttribute('aria-pressed'), 'true');
  assert.equal(sent[0].params.arguments.section, 'trash');
  await answer('list');
  assert.equal(tab('trash').getAttribute('aria-pressed'), 'true');
  assert.equal(document.getElementById('lookup').hidden, false);
  assert.equal(lookup.value, 'draft');
  assert.equal(document.getElementById('library').hasAttribute('aria-busy'), false);
  assert.equal(sent.length, 0);
  assert.equal(timers.size, 0);
});

test('history controls are separate from replay, private to the app and bound to a current preview', async t => {
  const { client, dir, call, event } = await connect(t, undefined, false, codex);
  const tool = (await client.listTools()).tools.find(x => x.name === 'replay_manage');
  assert.deepEqual(tool._meta.ui.visibility, ['app']);
  assert.equal(tool.annotations.readOnlyHint, false);
  assert.equal(tool.annotations.destructiveHint, true);
  const root = randomUUID(), second = randomUUID(), adjacent = randomUUID();
  await record(dir, root, { continuedBy: second });
  await record(dir, second, { parentId: root, rootId: root, round: 2, privateTurn: true, prompt: 'private-secret' });
  await record(dir, adjacent);
  const records = join(dir,'conversations'), index = join(records,'README.md');
  await mkdir(join(records, root), { recursive:true });
  await writeFile(index, link(adjacent) + link(root));
  await writeFile(join(records, root, 'README.md'), 'display copy');
  await writeFile(join(dir, second, 'tools.bin'), 'tool-secret');
  const {key} = await event({action:'list'});
  const manage = async args => {
    const r = await call('replay_manage', {key,...args});
    assert.ok(!r.isError, r.content[0].text);
    assert.doesNotMatch(JSON.stringify(r), /private-secret|native-secret|tool-secret|untrusted|endpoint-secret/);
    assert.doesNotMatch(JSON.stringify(r.content), /token|[0-9a-f]{8}-/);
    return r._meta.replay;
  };
  const denied = async args => assert.ok((await call('replay_manage', {key,...args})).isError);
  const ids = async section => (await event({action:'list',section})).items.map(i=>i.id);
  await denied({action:'archive',task:root,key:randomUUID()});
  await denied({action:'trash',task:second});
  await denied({action:'purge',task:root});
  await denied({action:'confirm',token:randomUUID()});
  assert.ok((await call('replay_event',{action:'trash',task:root,key})).isError);
  await manage({action:'archive',task:root});
  assert.deepEqual(await ids('recent'),[adjacent]);
  assert.deepEqual(await ids('archived'),[root]);
  await manage({action:'unarchive',task:root});
  assert.deepEqual(await ids('recent'),[root,adjacent]);
  const preview=await manage({action:'trash',task:root});
  assert.equal(preview.turns,2);
  assert.equal(preview.privateTurns,1);
  assert.ok(preview.bytes>0);
  assert.deepEqual(await ids('trash'),[]);
  await writeFile(join(dir, second,'tools.bin'), 'changed tool-secret');
  await denied({action:'confirm',token:preview.token});
  assert.deepEqual(await ids('recent'),[root,adjacent]);
  const {token}=await manage({action:'trash',task:root});
  await denied({action:'confirm',token,task:adjacent});
  await manage({action:'confirm',token});
  await denied({action:'confirm',token});
  assert.deepEqual(await ids('recent'),[adjacent]);
  assert.deepEqual(await ids('trash'),[root]);
  assert.ok((await call('replay_event',{action:'open',task:root,key})).isError);
  await assert.rejects(readFile(join(dir,second,'task.json')),{code:'ENOENT'});
  const expired=await manage({action:'empty'});
  await manage({action:'restore',task:root});
  await denied({action:'confirm',token:expired.token});
  assert.deepEqual(await ids('recent'),[root,adjacent]);
  assert.equal(await readFile(join(dir,second,'tools.bin'),'utf8'),'changed tool-secret');
  assert.equal(await readFile(join(records,root,'README.md'),'utf8'),'display copy');
  assert.match(await readFile(join(dir,second,'task.json'),'utf8'), /private-secret/);
  for(const task of [root, adjacent]){
    const info=await manage({action:'trash',task});
    await manage({action:'confirm',token:info.token});
  }
  const all=await manage({action:'empty'});
  assert.equal(all.count,2);
  assert.equal(all.turns,3);
  assert.equal(all.privateTurns,1);
  await manage({action:'confirm',token:all.token});
  assert.deepEqual(await ids('trash'),[]);
  for(const parent of [dir,records])assert.deepEqual(await readdir(join(parent,'.trash-v1')),[]);
  assert.match(await readFile(join(dir,'.closed-v1'),'utf8'),new RegExp(root));
});

test('Antigravity history pages older titles and archives without scanning raw task directories', async t => {
  const { dir, call, event } = await connect(t,globalUI);
  const ids=Array.from({length:24},()=>randomUUID());
  for(const id of ids)await record(dir,id);
  await mkdir(join(dir,'conversations'));
  await writeFile(join(dir,'conversations','README.md'),ids.map(id=>link(id).replace('untrusted','中文')).join(''));
  const first=await event({action:'list'});
  assert.equal(first.items.length,20);
  const rest=await event({action:'list',offset:first.next});
  assert.deepEqual([...first.items,...rest.items].map(r=>r.id),[...ids].reverse());
  const root=ids[0];
  const manage=args=>call('replay_manage',{key:first.key,...args});
  assert.ok(!(await manage({action:'archive',task:root})).isError);
  const archived=await event({action:'list',section:'archived'});
  assert.equal(archived.items[0].id,root);
  assert.equal((await event({action:'open',key:first.key,task:root})).turn.canSend,false);
  const info=(await manage({action:'trash',task:root}))._meta.replay;
  assert.ok(!(await manage({action:'confirm',token:info.token})).isError);
  const purge=(await manage({action:'purge',task:root}))._meta.replay;
  assert.ok(!(await manage({action:'confirm',token:purge.token})).isError);
  assert.deepEqual((await event({action:'list',section:'trash'})).items,[]);
  assert.ok((await manage({action:'restore',task:root})).isError);
});

test('auxiliary pane negotiates independently, attaches explicitly and releases a waiting live binding', async t => {
  const { client,dir,call,event } = await connect(t,{ [apps]:{}, [agy]:{entrypoints:['aux_pane']} });
  const tools=(await client.listTools()).tools;
  const entry=tools.find(x=>x.name==='pane_collaboration');
  assert.deepEqual(entry._meta[agy].entrypoints,[{type:'aux_pane',title:'协作面板'}]);
  assert.ok(!tools.find(x=>x.name==='replay_collaboration'));
  assert.equal(tools.find(x=>x.name==='show_collaboration')._meta[agy],undefined);
  for(const name of ['pane_collaboration','pane_connection','replay_event','replay_manage'])
    assert.deepEqual(tools.find(x=>x.name===name)._meta.ui.visibility,['app']);
  const page=(await client.readResource({uri:entry._meta.ui.resourceUri})).contents[0].text;
  assert.match(page,/connect-live/);
  assert.match(page,/permission_scope/);
  const root=randomUUID(),privateId=randomUUID();
  await record(dir,root,{initiatorModel:'sender',sessionPolicy:'resumable'});
  await record(dir,privateId,{privateTurn:true});
  const picker=await call(entry.name,{});
  const pane=picker._meta.pane;
  assert.ok(pane && !picker._meta.card && !JSON.stringify(picker.content).includes(pane));
  const key=(await event({action:'list'})).key;
  const read=await event({action:'open',task:root,key});
  assert.equal(read.turn.canSend,false);
  for(const args of [{task:root,pane:key},{task:root,pane:read.card.key},{task:privateId,pane},{task:root,pane,disconnect:randomUUID()}])
    assert.ok((await call('pane_connection',args)).isError);
  const live=await call('pane_connection',{task:root,pane});
  const binding=live._meta.card;
  assert.equal(binding.initiator,'sender');
  assert.notEqual(binding.key,read.card.key);
  const args={action:'sync',task:root,key:binding.key};
  const snapshot=JSON.parse((await call('inline_event',args)).content[0].text);
  assert.ok(snapshot.canSend);
  assert.ok((await call('replay_event',{action:'earlier',task:root,key:binding.key})).isError);
  const wait=call('inline_event',{...args,revision:snapshot.revision});
  await new Promise(resolve=>setTimeout(resolve,30));
  const before=Date.now();
  assert.ok(!(await call('pane_connection',{pane,disconnect:binding.key})).isError);
  await wait;
  assert.ok(Date.now()-before<5000);
  assert.ok((await call('inline_event',args)).isError);
  assert.ok(!(await call('replay_event',{action:'runtime',key:read.card.key,task:root})).isError);
});

test('project and favorite edits survive trash without changing task data or exposing private paths', async t=>{
  const {dir,call,event}=await connect(t,globalUI);
  const root=randomUUID(),other=randomUUID(),secret=randomUUID();
  const home=join(dir,'a','src'), records=join(dir,'conversations');
  for(const [id,cwd] of [[root,home],[other,join(dir,'b','src')],[secret,join(dir,'private')]])
    await record(dir,id,{cwd,privateTurn:id===secret});
  const raw=()=>readFile(join(dir,root,'task.json'),'utf8');
  const before=await raw();
  await mkdir(join(records,root),{recursive:true});
  await writeFile(join(records,'README.md'),link(other)+link(root));
  await writeFile(join(records,root,'README.md'),'copy');
  const list=async(section='recent')=>event({action:'list',section});
  const {key,items}=await list();
  assert.deepEqual(await readdir(join(dir,root)),['task.json']);
  assert.equal(items[0].workspace.name,'src');
  assert.notEqual(items[0].workspace.id,items[1].workspace.id);
  assert.ok(!JSON.stringify(items).includes(dir));
  const place=await event({action:'location',task:root,key});
  assert.deepEqual(place,{workspace:home,taskId:root,relative:join(root,'README.md'),absolute:join(records,root,'README.md')});
  for(const args of [{task:secret,key},{task:root,key:randomUUID()}])assert.ok((await call('replay_event',{action:'location',...args})).isError);
  const manage=async args=>{
    const response=await call('replay_manage',{key,...args});
    assert.ok(!response.isError,response.content[0].text);
    return response._meta.replay;
  };
  const edit=edit=>manage({action:'organize',edit});
  const {project}=await edit({action:'create_project',name:'Review'});
  assert.ok((await edit({action:'create_project',name:'review'})).issue);
  for(const bad of [{action:'move',task:secret,project},{action:'move',task:root,project:randomUUID()},
    {action:'move',task:root,target:other,project:items[0].workspace.id},{action:'rename',task:root,name:'bad\nlabel'}])
    assert.ok((await call('replay_manage',{key,action:'organize',edit:bad})).isError);
  const moved=await edit({action:'move',task:root,project:items[1].workspace.id,target:other});
  assert.equal(moved.item.project.id,items[1].workspace.id);
  await edit({action:'move',task:root,project});
  await edit({action:'rename_project',project,name:'复核'});
  await edit({action:'rename',task:root,name:'第一轮'});
  await edit({action:'favorite',task:root,favorite:true});
  await manage({action:'archive',task:root});
  assert.equal((await list('archived')).items[0].project.name,'复核');
  const {token}=await manage({action:'trash',task:root});
  await manage({action:'confirm',token});
  assert.equal((await list('trash')).items[0].title,'第一轮');
  assert.ok((await call('replay_event',{action:'location',task:root,key})).isError);
  await manage({action:'restore',task:root});
  const restored=(await list()).items[0];
  assert.equal(restored.favorite,true);
  assert.equal(restored.project.id,project);
  await edit({action:'remove_project',project});
  assert.equal((await list()).items[0].project,undefined);
  await edit({action:'rename',task:root,name:''});
  assert.equal((await list()).items[0].title,'读图记录');
  assert.equal(await raw(),before);
  await writeFile(join(dir,root,'.replay-v1.json'),'{');
  const incomplete=await list();
  assert.equal(incomplete.items.length,2);
  assert.ok(incomplete.notice);
});

test('initiator display fallback is request-scoped and never replaces a known label', async t=>{
  const {dir,client}=await connect(t,globalUI);
  const task_id=randomUUID();
  await record(dir,task_id);
  const show=async (_meta,initiator_model)=>(await client.callTool({name:'show_collaboration',arguments:{task_id,initiator_model},_meta}))._meta.card.initiator;
  assert.equal(await show({model:'sender-4'}),'sender-4');
  assert.equal(await show({modelId:'model-2'},'Custom'),'Custom');
  assert.equal(await show({'openai/model':'gpt-6.2-sol'}),'gpt-6.2-sol');
  for(const hint of [{},{model:'Codex'},{model:'Antigravity'},{model:'a\nb'},{model: {id:'bad'}},{model:'unknown'}])
    assert.equal(await show(hint),undefined);
});

test('project navigation bounds each page even with a large historical index',async t=>{
  const {dir,event}=await connect(t,undefined,false,codex);
  const ids=Array.from({length:21},()=>randomUUID());
  for(const id of ids)await record(dir,id,{cwd:join(dir,'same-workspace')});
  const records=join(dir,'conversations');
  await mkdir(records);
  const older=Array.from({length:1500},()=>link(randomUUID())).join('');
  await writeFile(join(records,'README.md'),older+ids.map(link).join(''));
  const first=await event({action:'list'});
  assert.deepEqual(first.items.map(row=>row.id),ids.slice(1).reverse());
  assert.equal(first.notice,undefined);
  assert.ok(first.next>0);
  const next=await event({action:'list',offset:first.next});
  assert.deepEqual(next.items.map(row=>row.id),[ids[0]]);
  assert.equal(next.items[0].workspace.id,first.items[0].workspace.id);
  assert.ok(next.next>0&&next.next<first.next);
  assert.ok(!(await readdir(dir)).includes('.replay-projects-v1.json'));
});
