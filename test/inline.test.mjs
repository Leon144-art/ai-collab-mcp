import './fixtures/chinese-ui.mjs';
import { cardResource } from '../.test-dist/card-resource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const readCard = () => cardResource(false, new URL('../dist/', import.meta.url).href);

test('stream beyond page one, skip folded bytes, catch up and replace the draft at completion', async t => {
  const { Store } = await import('../.test-dist/store.js');
  const { InlineCards } = await import('../.test-dist/inline.js');
  const { InlinePreview, page } = await import('../.test-dist/inline-preview.js');
  const dir = await mkdtemp(join(tmpdir(), 'long-inline-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const store = new Store(dir);
  const id = randomUUID(), key = randomUUID();
  const turn = {id, rootId:id, round:1, provider:'antigravity', createdAt:new Date().toISOString(),
    cwd:dir, status:'running', prompt:'demo', workerPid:process.pid, inlineView:true};
  const cards = new InlineCards({store});
  const live = new InlinePreview(store.path(id));
  const tail = join(store.path(id), 'preview.bin');
  const save = async text => {
    live.add(turn, text);
    await live.flush(turn);
    await store.write(turn);
  };
  const read = data => cards.handle({key, task:id, action:'sync', ...data}, new AbortController().signal);
  const first = 'a'.repeat(page-1) + '\ud83d';
  await save(first);
  await assert.rejects(readFile(tail), {code:'ENOENT'});
  await cards.attach(key,id,false);
  const start = await read({});
  assert.equal(start.text, first);
  const rest = '\ude80' + '测试'.repeat(page) + 'end';
  await save(rest.slice(0,7));
  const delta = await read({revision:start.revision,offset:page});
  assert.equal(delta.delta, page);
  assert.equal(delta.text, rest.slice(0,7));
  await save(rest.slice(7));
  const folded = await read({revision:'prior',offset:page,folded:true});
  assert.equal(folded.total, page + rest.length);
  assert.equal(folded.text, '');
  const catchUp = await read({action:'more',offset:page,pages:3});
  assert.equal(catchUp.text, rest);
  assert.equal((await read({revision:'prior',offset:page+7})).text, rest.slice(7,page));
  await save('!');
  assert.equal((await read({revision:'prior',offset:catchUp.total})).text, '!');
  turn.status='completed';
  turn.result='final';
  delete turn.preview;
  delete turn.previewLength;
  await store.write(turn);
  await live.dispose();
  const final = await read({revision:'prior',offset:page,folded:true});
  assert.equal(final.delta, undefined);
  assert.equal(final.text, 'final');
  await assert.rejects(readFile(tail), {code:'ENOENT'});
});

test('idle side panel filters stale file events within the same wait without previewing permissions again', async t=>{
  const {Store}=await import('../.test-dist/store.js');
  const {InlineCards}=await import('../.test-dist/inline.js');
  const {TaskChanges}=await import('../.test-dist/task-wait.js');
  const dir=await mkdtemp(join(tmpdir(),'card-wait-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=new Store(dir),id=randomUUID(),key=randomUUID();
  const turn={id,rootId:id,round:1,provider:'antigravity',cwd:dir,sessionId:'fixture',status:'completed',
    createdAt:new Date().toISOString(),prompt:'question',result:'before',access:'read-only'};
  await store.write(turn);
  let previews=0;
  const cards=new InlineCards({store,previewCardTurn:async()=>{previews++;return {access:'read-only',capabilities:[]}}});
  const sync=options=>cards.handle({key,task:id,action:'sync',...options},new AbortController().signal);
  await cards.attach(key,id,true);
  const {revision}=await sync({});
  const waits=[];
  t.mock.getter(TaskChanges.prototype,'watching',()=>true);
  t.mock.method(TaskChanges.prototype,'wait',async ms=>{
    waits.push(ms);
    assert.ok(waits.length<=2);
    if(waits.length===2)await store.write({...turn,result:'after'});
  });
  const next=await sync({revision,idle:true});
  assert.equal(next.text,'after');
  assert.equal(waits[0],20000);
  assert.ok(waits[1]>0&&waits[1]<=waits[0]);
  assert.equal(next.permissions,undefined);
  assert.equal(previews,1);
});

test('one inline card follows a real worker, queues once and reuses the session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inline-test-'));
  const client = new Client({ name: 'inline-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist/server.js')],
      env: { ...process.env, AI_COLLAB_STATE_DIR: dir, AI_COLLAB_MODEL_POLICY_FILE: await fixturePolicy(dir),
        AI_COLLAB_VIEW_DEFAULTS_FILE: join(dir, 'defaults'), AI_COLLAB_AGY_BIN: resolve('test/fixtures/fake-provider.mjs') } }));
    const tools = (await client.listTools()).tools;
    const show = tools.find(t => t.name === 'show_collaboration');
    assert.equal(show.inputSchema.properties.allow_input.default, true);
    assert.ok(!show.inputSchema.required.includes('allow_input'));
    assert.equal(show._meta['openai/ui'].preferredModelDisplayMode, 'inline');
    assert.equal(show._meta['com.google.antigravity/ui'], undefined);
    assert.deepEqual(tools.find(t => t.name === 'inline_event')._meta.ui.visibility, ['app']);
    assert.deepEqual(tools.find(t => t.name === 'inline_message')._meta.ui.visibility, ['app']);
    const listed = (await client.listResources()).resources.find(r => r.uri === show._meta.ui.resourceUri);
    assert.equal(listed?.mimeType, 'text/html;profile=mcp-app');
    assert.equal(listed?._meta?.ui?.prefersBorder, false);
    const resource = (await client.readResource({ uri: show._meta.ui.resourceUri })).contents[0];
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app');
    assert.equal(resource._meta?.ui?.prefersBorder, false);
    assert.match(resource.text, /ui\/notifications\/tool-result/);
    const raw = (name, args) => client.callTool({ name, arguments: args });
    const call = async (name, args) => {
      const r = await raw(name, args);
      assert.ok(!r.isError, r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    const first = await call('start_task', { provider:'antigravity', cwd:dir, model:'fixture-model',
      prompt:'INLINE_STREAM_FIXTURE', web:false, view:'inline', inherit_model_config:false });
    assert.equal(first.view_url, undefined);
    assert.equal(first.view,'inline');
    assert.match(first.view_hint,/show_collaboration/);
    const task_id = first.task_id;
    const ro = await raw('show_collaboration', {task_id,allow_input:false});
    const rw = await raw('show_collaboration', {task_id,initiator_model:'Sample 9'});
    assert.equal(ro._meta.card.initiator,undefined);
    assert.equal(rw._meta.card.initiator,'Sample 9');
    assert.ok(!rw.content[0].text.includes('Sample 9'));
    assert.ok((await raw('show_collaboration',{task_id,initiator_model:'unsafe\nrole'})).isError);
    const card = {key:rw._meta.card.key,task:rw._meta.card.task};
    assert.equal(JSON.stringify(rw.content).includes(card.key),false);
    const event = (action, options = {}) => call(['send','withdraw','clear'].includes(action)?'inline_message':'inline_event', {...card,action,...options});
    const denied = async opts => assert.ok((await raw('inline_message', { ...card,action:'send',prompt:'no',...opts })).isError);
    await denied(ro._meta.card);
    await denied({ key:randomUUID() });
    await denied({ task:randomUUID() });
    await denied({ source:'user' });
    await denied({ permissions:{approved:true} });
    await denied({ silent:true,permissions:{access:'read-only'} });
    let current = await event('sync');
    assert.ok(['running','starting'].includes(current.status));
    assert.equal(current.canSend,true);
    assert.deepEqual(current.permissions.current,[]);
    assert.deepEqual(current.permissions.tools,['web_fetch']);
    const readOnly = await event('sync',ro._meta.card);
    assert.equal(readOnly.canSend,false);
    assert.equal(readOnly.permissions,undefined);
    assert.equal((await event('send',{prompt:'withdraw this'})).pending,true);
    await event('withdraw');
    assert.equal((await event('send',{prompt:'real interjection'})).pending,true);
    await denied({});
    let partial = false;
    for (let i=0;i<10&&!current.next;i++) {
      const next = await event('sync',{revision:current.revision});
      assert.equal(next.permissions,undefined);
      if (!next.unchanged) current=next;
      if(current.status==='running'&&current.text==='Partial')partial=true;
    }
    assert.ok(partial);
    assert.equal(current.status,'completed');
    assert.ok(current.next);
    assert.notEqual(current.text,'Partial');
    await denied({});
    const second = await call('get_task',{task_id:current.next,wait_seconds:8,details:true});
    assert.equal(second.status,'completed');
    assert.equal(second.route.sender,'card');
    assert.deepEqual(second.capabilities,['web_fetch']);
    assert.equal(second.model_parameters.model_report,'matched');
    assert.equal(second.round,2);
    const attached = await raw('show_collaboration', {task_id,allow_input:false});
    assert.equal(attached._meta.card.task,current.next);
    assert.ok((await raw('inline_event',{...card,action:'send',prompt:'no'})).isError);
    const updated = await event('sync',{task:current.next});
    assert.equal(updated.prompt,'real interjection');
    const peer = (await raw('show_collaboration',{task_id,allow_input:true}))._meta.card;
    await event('send',{task:current.next,prompt:'discard this',silent:true});
    const saved = await event('sync',peer);
    assert.equal(saved.canSend,true);
    assert.ok(saved.noticeId);
    assert.ok(!JSON.stringify(saved).includes('discard this'));
    assert.equal((await event('sync',attached._meta.card)).noticeId,undefined);
    await denied({...attached._meta.card,action:'clear',notice_id:saved.noticeId});
    await denied({action:'clear',notice_id:saved.noticeId});
    await denied({...peer,action:'clear'});
    await event('clear',{...peer,notice_id:saved.noticeId});
    assert.equal((await event('sync',{task:current.next})).noticeId,undefined);
    const passive = await event('send',{task:current.next,prompt:'for next time',silent:true});
    assert.equal(passive.pending,false);
    const replacement = await event('sync',peer);
    assert.ok(replacement.noticeId && replacement.noticeId!==saved.noticeId);
    await denied({...peer,action:'clear',notice_id:saved.noticeId});
    await denied({task:current.next,prompt:'do not overwrite',silent:true});
    const stopped = await call('get_task',{task_id:current.next,details:true});
    assert.equal(stopped.continued_by,undefined);
    const third = await call('continue_task',{task_id:current.next,prompt:'normal next turn',wait_seconds:8});
    assert.equal(third.view,'inline');
    await denied({...peer,action:'clear',notice_id:replacement.noticeId});
    assert.equal((await event('sync',peer)).noticeId,undefined);
    assert.match(third.view_hint,/Reuse/);
    const routed = await call('get_task',{task_id:third.task_id,details:true});
    assert.deepEqual(routed.route.notice,{sender:'card',recipient:'agent',reply_required:false});
    assert.equal(routed.round,3);
    assert.equal((await event('runtime',{task:third.task_id})).includesCardNotice,true);
    assert.equal(routed.status,'completed');
    const past = await event('earlier',{task:third.task_id});
    assert.deepEqual(past.turns.map(t=>t.round),[2,1]);
    assert.equal(past.turns[0].previous,task_id);
    assert.ok(past.turns.every(t=>!t.noticeId&&!t.permissions));
    assert.equal(past.turns[1].previous,null);
    assert.equal(past.turns[1].prompt,'INLINE_STREAM_FIXTURE');
    assert.ok(past.turns[1].text);
    assert.equal(past.turns[1].trace.count,1);
    assert.equal(past.turns[0].trace.details,true);
    assert.ok(!JSON.stringify(past).includes('/tmp/sample.txt'));
    const request = await event('request');
    assert.ok(request.injection && request.input.includes(request.prompt));
    const summary = await event('tools');
    assert.equal(summary.tools[0].name,'read_file');
    assert.equal(summary.tools[0].input,undefined);
    assert.equal(summary.tools[0].title,'读取 sample.txt · 第 1–5 行');
    assert.ok(!JSON.stringify(summary).includes('/tmp/sample.txt'));
    const record = await event('tool',{index:0});
    assert.match(record.input,/sample.txt/);
    assert.equal(record.output,'5 lines, 40 bytes');
    assert.equal((await event('files')).entries[0].path,'/tmp/sample.txt');
    assert.ok((await event('usage')).reports.length);
    assert.equal((await event('runtime')).provider,'antigravity');
    assert.equal((await event('runtime')).modelReport,'matched');
    assert.ok((await raw('inline_event',{...card,action:'tool',index:1})).isError);
    assert.deepEqual((await event('earlier')).turns,[]);
    assert.deepEqual((await event('later')).turns.map(t=>t.round),[2,3]);
    assert.equal((await raw('show_collaboration',{task_id}))._meta.card.task,third.task_id);
    const task = async id=>JSON.parse(await readFile(join(dir,id,'task.json'),'utf8'));
    assert.equal((await task(task_id)).preview,undefined);
    assert.equal((await task(current.next)).sessionId,(await task(task_id)).sessionId);
    assert.equal((await task(current.next)).resumeSessionId,(await task(task_id)).sessionId);

    // Paging must respect both the conversation boundary and private turns.
    const ids=Array.from({length:7},()=>randomUUID());
    const seed=async(i,overrides={})=>{
      await mkdir(join(dir,ids[i]),{recursive:true});
      await writeFile(join(dir,ids[i],'task.json'), JSON.stringify({
        id:ids[i],rootId:ids[0],parentId:ids[i-1],continuedBy:ids[i+1],round:i+1,
        createdAt:new Date().toISOString(),provider:'antigravity',status:'completed',
        privateTurn:i===5,prompt:i===5?'private prompt':'question',result:i===5?'private answer':'answer',...overrides,
      }));
    };
    await Promise.all(ids.map((_,i)=>seed(i)));
    const extra=(await raw('show_collaboration',{task_id:ids[6]}))._meta.card;
    const page=await event('earlier',extra);
    assert.deepEqual(page.turns.map(t=>t.round),[6,5,4,3]);
    assert.equal(page.turns[0].trace,null);
    assert.equal(page.turns[0].redacted,true);
    assert.ok(!('redacted' in page.turns[1]));
    assert.ok(!JSON.stringify(page).includes('private'));
    for(const action of ['request','tools','tool','files','usage','runtime']){
      assert.ok((await raw('inline_event',{...extra,action,task:ids[5],index:0})).isError);
      assert.ok((await raw('inline_event',{...card,action,task:ids[6],index:0})).isError);
    }
    await seed(4,{continuedBy:ids[6]});
    assert.ok((await raw('inline_event',{...extra,action:'earlier'})).isError);
  } finally { await client.close(); await rm(dir,{recursive:true,force:true}); }
});

test('inline presentation keeps summaries compact and scrolling interruptible', async () => {
  const { runInNewContext } = await import('node:vm');
  const { parseHTML } = await import('linkedom/worker');
  const { document, Event } = parseHTML(await readCard());
  const stream=document.getElementById('stream');
  Object.defineProperties(stream,{
    scrollTop:{writable:true,value:0},scrollHeight:{value:640},clientHeight:{value:320},
  });
  const media={matches:false,addEventListener(){}};
  let step;
  const context={
    document, parent:{postMessage(){}}, addEventListener(){}, setTimeout(){}, performance:{now:()=>0},
    requestAnimationFrame(fn){step=fn;return 1}, cancelAnimationFrame(){step=null}, matchMedia:()=>media,
  };
  runInNewContext(document.querySelector('script').textContent,context);
  const { actionTitle,resultText,parameters }=context.presentation;
  const data=JSON.stringify({Path:'/tmp/demo.md',StartLine:1,EndLine:9});
  const label=actionTitle('read_file',data);
  assert.equal(label,'读取 demo.md · 第 1–9 行');
  assert.equal(parameters(data,label).length,1);
  assert.equal(resultText('read_file','9 lines, 549 bytes','completed'),'读取了 9 行，共 549 字节');
  assert.equal(resultText('read_file','9 lines, 549 bytes','failed'),'9 lines, 549 bytes');
  assert.equal(actionTitle('Read','{"file_path":"C:\\\\demo.md"}'),'读取 demo.md');
  assert.equal(actionTitle('command_execution','cat notes.md'),'运行命令 cat notes.md');
  assert.equal(actionTitle('web_search','a\nb'),'搜索网页 a b');
  assert.equal(actionTitle('custom.tool','{"command":"x"}'),'custom.tool');
  assert.equal(resultText('custom.tool','{"content":[{"type":"text","text":"a\\nb"}]}','completed'),'a b');
  assert.ok(resultText('custom.tool','x'.repeat(4000),'completed').length<=181);
  context.bottom(true);
  step(70);
  assert.ok(stream.scrollTop>0&&stream.scrollTop<320);
  stream.dispatchEvent(new Event('wheel'));
  assert.equal(step,null);
  media.matches=true;
  context.bottom(true);
  assert.equal(stream.scrollTop,320);
  assert.equal(step,null);
});

function wireSelects(document) {
  // LinkeDOM exposes read-only select.value, including the lazy approval menu.
  const wireSelect = select => {
    let current = select.options?.[0]?.value ?? select.querySelector('option')?.getAttribute('value') ?? '';
    Object.defineProperties(select, {
      value: { get: () => current, set: v => { current = String(v); } },
      selectedOptions: { get: () => [select.querySelector(`option[value="${current}"]`) ?? select.querySelector('option')] },
    });
    return select;
  };
  for (const select of document.querySelectorAll('select')) wireSelect(select);
  const createElement = document.createElement.bind(document);
  document.createElement = (tag,...args) => tag === 'select' ? wireSelect(createElement(tag,...args)) : createElement(tag,...args);
}

test('inline card handles bidirectional JSON-RPC, host styles, capabilities and teardown', async () => {
  const { runInNewContext } = await import('node:vm');
  const { parseHTML } = await import('linkedom/worker');
  const html = await readCard();
  const boot = (clock = Date) => {
    const { document } = parseHTML(html);
    wireSelects(document);
    const sent = [];
    const listeners = [];
    const timers = new Map();
    let observing = false;
    let timerId = 0;
    const parent = { postMessage(msg) { sent.push(JSON.parse(JSON.stringify(msg))); } };
    const context = {
      document, parent, Date: clock,
      // The color fixture below supplies already-resolved opaque sRGB values.
      getComputedStyle: el => el.style,
      addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
      ResizeObserver: class {
        observe() { observing = true; }
        disconnect() { observing = false; }
      },
      setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
      clearTimeout(id) { timers.delete(id); },
      performance: { now: () => 0 },
      requestAnimationFrame: () => 1, cancelAnimationFrame() {},
      matchMedia: () => ({ matches: true, addEventListener() {} }),
    };
    runInNewContext(document.querySelector('script').textContent, context);
    const deliver = (data, source = parent) => { for (const fn of listeners) fn({ source, data }); };
    const flush = () => new Promise(r => setImmediate(r));
    return { document, sent, timers, deliver, flush, observing: () => observing };
  };

  // Ping with colliding ID, numeric 0, string ID, and unknown method must not clobber ui/initialize.
  const host = boot();
  assert.equal(host.sent.length, 1);
  const initReq = host.sent[0];
  assert.equal(initReq.method, 'ui/initialize');
  assert.equal(initReq.id, 1);
  host.deliver({ jsonrpc: '2.0', id: 1, method: 'ping' });
  host.deliver({ jsonrpc: '2.0', id: 0, method: 'ping' });
  host.deliver({ jsonrpc: '2.0', id: 'p-str', method: 'ping' });
  host.deliver({ jsonrpc: '2.0', id: 'bad', method: 'host/unknown' });
  assert.deepEqual(host.sent.slice(1), [
    { jsonrpc: '2.0', id: 1, result: {} },
    { jsonrpc: '2.0', id: 0, result: {} },
    { jsonrpc: '2.0', id: 'p-str', result: {} },
    { jsonrpc: '2.0', id: 'bad', error: { code: -32601, message: 'Method not found' } },
  ]);
  // Initialize still pending until real host response arrives.
  assert.ok(!host.sent.some(m => m.method === 'ui/notifications/initialized'));
  host.deliver({
    jsonrpc: '2.0', id: 1,
    result: {
      hostCapabilities: { message: { text: {} }, updateModelContext: {} },
      hostContext: { theme: 'dark', styles: { variables: { '--font-sans': 'Inter, sans-serif', '--paper': '#000', '--ink': '#fff' } } },
    },
  });
  await host.flush();
  assert.ok(host.sent.some(m => m.method === 'ui/notifications/initialized'));
  const rootStyle = host.document.documentElement.style;
  assert.equal(rootStyle.getPropertyValue('--scheme'), 'dark');
  assert.equal(rootStyle.getPropertyValue('--font-sans'), 'Inter, sans-serif');
  assert.equal(rootStyle.getPropertyValue('--paper'), '');
  // Empty updateModelContext {} must NOT be treated as text-capable.
  assert.equal(host.document.getElementById('to').value, 'b');

  // Partial host-context-changed updates preserve existing theme/font.
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
  assert.equal(rootStyle.getPropertyValue('--scheme'), 'light');
  assert.equal(rootStyle.getPropertyValue('--font-sans'), 'Inter, sans-serif');
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { styles: { variables: { '--font-sans': '"IBM Plex Sans", sans-serif' } } } });
  assert.equal(rootStyle.getPropertyValue('--scheme'), 'light');
  assert.equal(rootStyle.getPropertyValue('--font-sans'), '"IBM Plex Sans", sans-serif');

  // Follow client through missing, partial and invalid colors, preserving manual choices.
  const root = host.document.documentElement;
  const tones = host.document.getElementById('tones');
  const clientTone = tones.querySelector('[value=host]');
  const metadata = variables => host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { styles: { variables } } });
  metadata({ '--font-text-md-size': '15.5px' });
  assert.equal(rootStyle.getPropertyValue('--font-text-md-size'), '15.5px');
  for (const value of ['0px', '13px;opacity:0', 'var(--unknown)', null]) {
    metadata({ '--font-text-md-size': value });
    assert.equal(rootStyle.getPropertyValue('--font-text-md-size'), '15.5px');
  }
  const count = host.sent.length;
  const fallback = tones.querySelector('small');
  assert.equal(root.dataset.tone, 'host');
  assert.equal(fallback.hidden, false);
  assert.equal(clientTone.disabled, false);
  metadata({ '--color-background-primary': 'rgb(248, 246, 241)', '--font-mono': 'Menlo, monospace' });
  assert.equal(fallback.hidden, false);
  metadata({ '--color-text-primary': 'rgb(24, 33, 50)' });
  assert.equal(rootStyle.getPropertyValue('--font-mono'), 'Menlo, monospace');
  assert.equal(clientTone.disabled, false);
  assert.equal(root.dataset.tone, 'host');
  assert.equal(fallback.hidden, true);
  host.document.getElementById('palette').click();
  assert.equal(tones.hidden, false);
  clientTone.click();
  assert.equal(tones.hidden, false);
  host.document.getElementById('settings-close').click();
  assert.equal(tones.hidden, true);
  assert.equal(root.dataset.tone, 'host');
  assert.equal(rootStyle.getPropertyValue('--host-paper'), 'rgb(248,246,241)');
  assert.equal(rootStyle.getPropertyValue('--host-ink'), 'rgb(24,33,50)');
  assert.equal(rootStyle.getPropertyValue('--host-scheme'), 'light');
  metadata({ '--color-text-primary': 'rgb(232, 230, 235)', '--font-mono': 'var(--unsafe)' });
  assert.equal(fallback.hidden, false);
  assert.equal(root.hasAttribute('data-host-colors'), false);
  assert.equal(rootStyle.getPropertyValue('--font-mono'), 'Menlo, monospace');
  assert.equal(root.dataset.tone, 'host');
  metadata({ '--color-text-primary': 'rgb(24, 33, 50)' });
  assert.equal(root.hasAttribute('data-host-colors'), true);
  tones.querySelector('[value=black]').click();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } });
  assert.equal(root.hasAttribute('data-host-colors'), false); // Stale light pair until the dark variables arrive.
  assert.equal(fallback.hidden, true); // Manual black.
  metadata({ '--color-background-primary': 'rgb(20, 20, 20)', '--color-text-primary': 'rgba(255, 255, 255, 0.9)' });
  assert.equal(rootStyle.getPropertyValue('--host-ink'), 'rgb(232,232,232)');
  assert.equal(clientTone.disabled, false);
  assert.equal(root.dataset.tone, 'black');
  metadata({ '--color-background-primary': 'url(https://example.invalid)' });
  assert.equal(rootStyle.getPropertyValue('--host-paper'), '');
  assert.equal(host.sent.length, count);

  // Tool cancellation updates status when unbound.
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: '用户已取消' } });
  assert.equal(host.document.getElementById('state').textContent, '已取消');
  assert.equal(host.document.getElementById('note').textContent, '用户已取消');

  // Teardown acknowledges and blocks further polling without cancelling tasks.
  const beforeTeardown = host.sent.length;
  host.deliver({ jsonrpc: '2.0', id: 'td-1', method: 'ui/resource-teardown', params: {} });
  assert.deepEqual(host.sent[beforeTeardown], { jsonrpc: '2.0', id: 'td-1', result: {} });
  assert.equal(host.timers.size, 0);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { _meta: { card: { key: randomUUID(), task: randomUUID() } } } });
  assert.equal(host.sent.slice(beforeTeardown + 1).length, 0);

  // Host with explicit text capabilities keeps default 'ab' route.
  const capable = boot();
  capable.deliver({
    jsonrpc: '2.0', id: 1,
    result: { hostCapabilities: { message: { text: {} }, updateModelContext: { text: {} } }, hostContext: { theme: 'light' } },
  });
  await capable.flush();
  assert.equal(capable.document.getElementById('to').value, 'ab');

  // Advance a virtual clock between sync responses. No idle timer or background polling.
  let now = 100;
  const idle = boot({ now: () => now });
  idle.deliver({ jsonrpc: '2.0', id: 1, result: { hostCapabilities: {} } });
  await idle.flush();
  const original = { key: randomUUID(), task: randomUUID() };
  idle.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { _meta: { card: original } } });
  const state = idle.document.getElementById('state'), refresh = idle.document.getElementById('refresh');
  const respond = async value => {
    const call = idle.sent.at(-1);
    assert.equal(call.params.arguments.action, 'sync');
    idle.deliver({ jsonrpc: '2.0', id: call.id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
    await idle.flush();
  };
  const tick = () => {
    assert.equal(idle.timers.size, 1);
    const [id, fire] = idle.timers.entries().next().value;
    idle.timers.delete(id);
    void fire();
  };
  const done = { revision: 'r1', id: original.task, round: 1, previous: null, status: 'completed',
    model: 'model', sender: '发起方', canSend: false, prompt: 'q', text: 'answer', total: 6, offset: 0 };
  await respond({ ...done, pending: true });
  now += 40000;
  tick();
  await respond({ unchanged: true });
  assert.equal(state.textContent, '已完成');
  tick();
  await respond({ ...done, revision: 'r2' });
  const track = idle.document.getElementById('sync-toggle');
  assert.equal(track.hidden,false);
  assert.equal(track.getAttribute('aria-checked'),'false');
  assert.ok(track.querySelector('#sync-digits').textContent.startsWith('35s'));
  now += 34999;
  tick();
  assert.equal(idle.sent.at(-1).params.arguments.wait_ms,1);
  await respond({ unchanged: true });
  assert.equal(state.textContent, '已完成');
  now++;
  tick();
  await respond({ unchanged: true });
  assert.equal(state.textContent, '已完成 · 已暂停同步');
  assert.equal(refresh.getAttribute('aria-label'), '刷新会话并恢复同步');
  assert.equal(idle.timers.size, 0);
  const stay=idle.document.getElementById('keep-sync');
  const placement=params=>idle.deliver({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params});
  assert.equal(stay.parentElement.hidden,false);
  assert.ok(!stay.checked);
  placement({containerDimensions:{width:390}});
  assert.ok(!stay.checked); // A narrow inline card is not necessarily pinned.
  placement({placement:'panel'});
  assert.equal(track.getAttribute('aria-checked'),'true');
  assert.ok(stay.checked);
  assert.equal(state.textContent,'同步中');
  await respond(done);
  now+=120000;
  tick();
  assert.equal(idle.sent.at(-1).params.arguments.idle,true);
  await respond({unchanged:true});
  assert.equal(state.textContent,'已完成');
  assert.equal(idle.timers.size,1);
  placement({displayMode:'inline'});
  assert.equal(stay.checked,false);
  placement({displayMode:'pip'});
  assert.ok(stay.checked);
  stay.checked=false;stay.onchange();
  placement({placement:'panel'});
  assert.equal(stay.checked,false); // Manual override is local to this card.
  now+=35000;
  tick();
  await respond({unchanged:true});
  assert.equal(state.className,'paused');
  assert.equal(track.getAttribute('aria-checked'),'false');
  track.click();
  assert.ok(stay.checked);
  const pendingCalls=idle.sent.length;
  for (const key of ['ArrowLeft','ArrowRight']) track.onkeydown({key,preventDefault(){}});
  assert.equal(idle.sent.length,pendingCalls);
  await respond(done);
  tick();
  idle.document.hidden=true;
  idle.document.dispatchEvent(new idle.document.defaultView.Event('visibilitychange'));
  await respond({unchanged:true});
  assert.equal(idle.timers.size,0);
  idle.document.hidden=false;
  idle.document.dispatchEvent(new idle.document.defaultView.Event('visibilitychange'));
  await respond(done);
  stay.checked=false;stay.onchange();
  now+=35000;
  tick();
  await respond({unchanged:true});
  assert.equal(state.className,'paused');
  const beforeWake = idle.sent.length;
  refresh.onclick();
  assert.equal(idle.sent.length, beforeWake + 1);
  assert.deepEqual(idle.sent.at(-1).params.arguments, { ...original, action: 'sync' });
  const next = randomUUID();
  await respond({ ...done, next, revision: 'r3' });
  tick();
  assert.equal(idle.sent.at(-1).params.arguments.task, next);
  await respond({ ...done, id: next, round: 2, previous: original.task, revision: 'r4', status: 'running' });
  assert.equal(state.textContent, '生成中');
  assert.equal(refresh.getAttribute('aria-label'), '刷新会话');
  assert.equal(idle.document.getElementById('turns').children.length, 2);
  assert.equal(idle.timers.size, 1);

  // Repeated host bindings, placement changes and overlapping deltas must
  // share this card's wait and leave a single copy of the reply.
  const delta={...done,id:next,round:2,previous:original.task,revision:'r5',status:'running',delta:6,text:'!',total:7};
  for(let i=0;i<2;i++){
    tick();
    const sent=idle.sent.length;
    idle.deliver({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:{_meta:{card:original}}});
    placement({placement:'panel'});
    track.click();track.click();
    assert.equal(idle.sent.length,sent);
    assert.equal(idle.sent.at(-1).params.arguments.task,next);
    await respond(delta);
    assert.equal(idle.timers.size,1);
  }
  const replies=idle.document.querySelectorAll('#turns .body');
  assert.equal(replies.length,2);
  assert.equal(replies[1].textContent.trim(),'answer!');
  assert.ok(!idle.sent.some(m=>m.params?.name==='inline_message'));

  // Teardown while a sync RPC is in-flight ignores the late response and stops polling.
  const inflight = boot();
  inflight.deliver({ jsonrpc: '2.0', id: 1, result: { hostCapabilities: {}, hostContext: { theme: 'light' } } });
  await inflight.flush();
  const key = randomUUID(), taskId = randomUUID();
  inflight.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { _meta: { card: { key, task: taskId } } } });
  const syncCall = inflight.sent.find(m => m.method === 'tools/call' && m.params?.name === 'inline_event');
  assert.ok(syncCall);
  assert.equal(inflight.observing(), true);
  assert.equal(inflight.timers.size, 1);
  const countBeforeTeardown = inflight.sent.length;
  inflight.deliver({ jsonrpc: '2.0', id: 'td-2', method: 'ui/resource-teardown', params: {} });
  assert.equal(inflight.observing(), false);
  assert.equal(inflight.timers.size, 0);
  assert.deepEqual(inflight.sent[countBeforeTeardown], { jsonrpc: '2.0', id: 'td-2', result: {} });
  inflight.deliver({
    jsonrpc: '2.0', id: syncCall.id,
    result: {
      content: [{ type: 'text', text: JSON.stringify({
        revision: 'r1', id: taskId, round: 1, previous: null, status: 'completed',
        model: 'gpt-6.3-astra', sender: '发起方', canSend: false, prompt: 'q',
        text: 'late reply', total: 10, offset: 0,
      }) }],
    },
  });
  await inflight.flush();
  assert.equal(inflight.document.getElementById('turns').children.length, 0);
  assert.equal(inflight.sent.length, countBeforeTeardown + 1);
  assert.equal(inflight.timers.size, 0);
});

test('inline card renders safe Markdown while streaming, preserves pagination and gates links', async () => {
  const { runInNewContext } = await import('node:vm');
  const { parseHTML } = await import('linkedom/worker');
  const html = await readCard();
  // Single self-contained document without heavy viewer-only chunks or broken script tags.
  assert.equal(html.match(/<script>/g)?.length, 1);
  assert.equal(html.match(/<\/script>/g)?.length, 1);
  assert.ok(!html.includes('/view-markdown.js'));
  assert.ok(!html.includes('Temml-Local'));
  assert.ok(html.includes('Latin Modern Math'));
  assert.ok(html.includes('Collab Math'));
  const font = await readFile(resolve('src/fonts/collab-math.woff2'), 'base64');
  assert.ok(html.includes('data:font/woff2;base64,' + font));
  assert.ok((await readFile(resolve('dist/view-style.css'), 'utf8')).includes(font));
  assert.match(await readFile(resolve('dist/THIRD_PARTY_NOTICES.txt'), 'utf8'), /Collab Math[\s\S]+GUST Font License/);
  assert.doesNotMatch(html,/\/\* inline-(?:tex|format|markdown)/);

  const boot = (hostCapabilities = { openLinks: {} }, localStorage) => {
    const { document } = parseHTML(html);
    // LinkeDOM has no compatMode. Match a browser loading our standards-mode document.
    assert.equal(document.doctype?.name, 'html');
    Object.defineProperty(document, 'compatMode', { value: 'CSS1Compat' });
    wireSelects(document);
    const stream = document.getElementById('stream');
    Object.defineProperties(stream, {
      scrollTop: { writable: true, value: 0 },
      scrollHeight: { value: 900 },
      clientHeight: { value: 320 },
    });
    const sent = [];
    const listeners = [];
    const parent = { postMessage(msg) { sent.push(JSON.parse(JSON.stringify(msg))); } };
    const context = {
      document, parent, URL, localStorage,
      addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
      setTimeout() { return 1; }, clearTimeout() {},
      performance: { now: () => 0 },
      requestAnimationFrame: () => 1, cancelAnimationFrame() {},
      matchMedia: () => ({ matches: true, addEventListener() {} }),
    };
    runInNewContext(document.querySelector('script').textContent, context);
    const deliver = data => { for (const fn of listeners) fn({ source: parent, data }); };
    deliver({ jsonrpc: '2.0', id: 1, result: { hostCapabilities, hostContext: { theme: 'light' } } });
    return { document, stream, sent, deliver, context, flush: () => new Promise(r => setImmediate(r)) };
  };

  const host = boot({ openLinks: {} });
  await host.flush();
  const baseTurn = {
    id: 't1', round: 1, sender: '发起方', prompt: 'review', previous: null, next: undefined,
    model: 'gpt-6.3-astra', canSend: false, offset: 0,
  };

  // Permission controls are lazy. Older servers without a draft still use send-time changes.
  const edit = boot({});
  const details = edit.document.querySelector('#permissions');
  const scope = {provider:'antigravity',access:'read-only',current:[],tools:['web_fetch'],available:['web_fetch','shell'],
    nextDomains:[],domains:[],context:'clean'};
  const pref=boot({});
  pref.context.showPermissions({id:'p1',permissions:{...scope,current:['web_fetch'],defaults:{
    model:'fixture',available:['web_fetch'],tools:[],scope:'session'
  }}});
  const section=pref.document.querySelector('#model-settings');
  assert.equal(section.childElementCount,0);
  pref.document.querySelector('#model-tab').click();
  assert.equal(section.hidden,false);
  assert.equal(section.querySelector('[name=default-shell]'),null);
  assert.equal(section.querySelector('[name=default-web_fetch]').checked,false);
  const editor=pref.document.querySelector('#permissions');
  editor.open=true;editor.ontoggle();
  assert.equal(editor.querySelector('[name=permission_scope]').value,'session');
  assert.ok(editor.querySelector('[name=web_fetch]').checked);
  assert.match(editor.querySelector('.scope-note').textContent,/沿用会话权限/);
  pref.context.showPermissions({id:'p2',permissions:{...scope,defaults:undefined}});
  assert.ok(pref.document.querySelector('#model-tab').hidden);
  assert.equal(section.childElementCount,0);
  edit.context.showPermissions({id:'t1',permissions:scope});
  assert.equal(details.querySelector('input,select'),null);
  details.open=true;
  details.ontoggle();
  const changes=()=>JSON.parse(runInNewContext('JSON.stringify(permissionChange?.()??null)',edit.context));
  assert.equal(changes(),null);
  assert.equal(details.querySelector('[name=access]').value,'read-only');
  assert.equal(details.querySelector('[name=permission_scope]').value,'turn');
  assert.ok(details.querySelector('.scope button').hidden);
  assert.match(details.querySelector('.scope-note').textContent,/下一轮恢复.*网页读取开启/);
  assert.equal(details.querySelector('[name=approval_mode]'),null);
  assert.match(details.querySelector('.why').textContent,/不支持/);
  assert.equal(details.querySelector('[name=web_fetch]').getAttribute('role'),'switch');
  const file=details.querySelector('textarea');
  assert.equal(file.parentElement.hasAttribute('open'),false);
  file.value='/tmp/example.txt';
  assert.deepEqual(changes(),{read_paths:['/tmp/example.txt'],permission_scope:'turn'});
  const shell=details.querySelector('[name=shell]');
  shell.checked=true;
  details.querySelector('#choices').oninput({target:shell});
  assert.deepEqual(changes().capabilities,['web_fetch','shell']);
  assert.equal(details.querySelector('.scope button').hidden,false);
  assert.match(details.querySelector('.scope-note').textContent,/下一轮结束后恢复.*命令执行关闭/);
  assert.doesNotMatch(details.querySelector('.scope-note').textContent,/网页读取/);
  edit.context.showPermissions({id:'temp',permissions:{...scope,current:['web_fetch','shell']}});
  assert.ok(details.querySelector('.scope button').hidden);
  assert.match(details.querySelector('.scope-note').textContent,/下一轮恢复.*命令执行关闭/);
  edit.context.showPermissions({id:'t2',permissions:{...scope,provider:'claude',approval:{live:'tool_prompts',auto:'classifier'},mode:'deny',currentMode:'deny'}});
  assert.equal(changes(),null);
  const policy=details.querySelector('[name=approval_mode]');
  policy.value='auto';
  assert.deepEqual(changes(),{approval_mode:'auto',permission_scope:'turn'});
  policy.value='review';
  details.querySelector('[name=permission_scope]').value='session';
  assert.deepEqual(changes(),{approval_mode:'review',permission_scope:'session'});
  edit.context.showPermissions({id:'a1',permissions:{...scope,approval:{live:'acp',auto:'acp'},mode:'review',currentMode:'review'}});
  const acpMode=details.querySelector('[name=approval_mode]'), acpShell=details.querySelector('[name=shell]');
  Object.assign(edit.context,{innerWidth:390,innerHeight:620,removeEventListener(){}});
  const trigger=acpMode.previousElementSibling;
  trigger.getBoundingClientRect=()=>({top:110,bottom:146,right:370});
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  assert.equal(edit.document.querySelector('#pick-menu [aria-checked=true]').textContent,'手动审查');
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
  assert.equal(edit.document.querySelector('#pick-menu'),null);
  trigger.click();
  edit.document.querySelector('#pick-menu').lastElementChild.click();
  assert.equal(edit.document.querySelector('#pick-menu'),null);
  assert.equal(acpMode.value,'auto');
  assert.equal(acpShell.disabled,false);
  assert.deepEqual(changes(),{approval_mode:'auto',permission_scope:'turn'});
  acpShell.checked=true;
  details.querySelector('#choices').oninput({target:acpShell});
  assert.deepEqual(changes(),{approval_mode:'auto',capabilities:['web_fetch','shell'],permission_scope:'turn'});
  assert.match(details.querySelector('#choices>p').textContent,/联网.*沙箱外/);
  edit.context.showPermissions({id:'c1',permissions:{...scope,provider:'codex',approval:{live:'app_server_read_paths',auto:'auto_review'},mode:'deny',currentMode:'deny'}});
  const codexMode=details.querySelector('[name=approval_mode]'),writes=details.querySelector('[name=access]');
  assert.equal(codexMode.children.length,3);
  assert.equal(codexMode.children[2].hasAttribute("disabled"),false);
  codexMode.value='auto';
  details.querySelector('#choices').oninput({target:codexMode});
  assert.deepEqual(changes(),{approval_mode:'auto',permission_scope:'turn'});
  writes.value='workspace-write';
  details.querySelector('#choices').oninput({target:writes});
  assert.equal(codexMode.children[2].hasAttribute("disabled"),false);
  codexMode.value='auto';
  details.querySelector('#choices').oninput({target:codexMode});
  assert.equal(writes.hasAttribute("disabled"),false);
  assert.deepEqual(changes(),{access:'workspace-write',approval_mode:'auto',permission_scope:'turn'});
  assert.match(details.querySelector('summary span').textContent,/可读写.*自动审查/);
  const exec={...scope,provider:'codex',nativeShell:true,tools:['web_search'],current:['web_search'],available:['web_search','shell']};
  edit.context.showPermissions({id:'exec',permissions:exec});
  assert.equal(details.querySelector('[name=shell]'),null);
  assert.equal(details.querySelector('[name=approval_mode]'),null);
  assert.match(details.querySelector('summary small').textContent,/原生命令执行/);
  const duration=details.querySelector('[name=permission_scope]');
  duration.value='session';
  assert.equal(changes(),null);
  const web=details.querySelector('[name=web_search]');
  web.checked=false;
  details.querySelector('#choices').oninput({target:web});
  assert.deepEqual(changes(),{capabilities:[],permission_scope:'session'});
  assert.match(details.querySelector('summary span').textContent,/网页搜索关闭/);
  edit.context.showPermissions({id:'t3',permissions:{blocked:true}});
  assert.equal(details.querySelector('summary small').textContent,'');
  assert.equal(details.querySelector('[name=access]'),null);
  assert.equal(changes(),null);

  // Only public questions follow this local preference. Streaming preserves per-row overrides.
  const store = new Map();
  const storage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
  const sample = { ...baseTurn, status: 'running', text: '', total: 0 };
  const card = boot({}, storage);
  await card.flush();
  const toggle = card.document.querySelector('#tones input');
  const question = card.context.put(sample).article.querySelector('details');
  assert.equal(question.hasAttribute('open'), false);
  const sent = card.sent.length;
  const choose = (doc, key, value) => {
    const select = doc.getElementById(key);
    assert.ok(select.querySelector('option[value="' + value + '"]'));
    select.value = value;
    select.onchange();
  };
  const root = card.document.documentElement;
  const reading = boot({},storage);
  const firstPage = 'x'.repeat(8192);
  const reply = reading.context.put({...sample,text:firstPage,total:8192});
  const originalPrompt = reply.article.querySelector('details');
  choose(reading.document,'reply-limit','4096');
  assert.equal(reply.body.textContent.length,4096);
  assert.match(reply.more.textContent,/50%.*8192/);
  reading.context.put({...sample,delta:8192,text:'',total:10240});
  assert.match(reply.more.textContent,/40%.*10240/);
  assert.equal(originalPrompt.hasAttribute('open'),false);
  assert.equal(boot({},storage).context.put({...sample,text:firstPage,total:8192}).body.textContent.length,4096);
  reading.context.put({...sample,delta:8192,text:' **tail**',total:8201});
  reply.more.onclick();
  assert.equal(reply.body.querySelector('strong').textContent,'tail');
  assert.equal(reply.more.hidden,true);
  choose(reading.document,'reply-limit','all');
  reading.context.put({...sample,delta:8201,text:' next',total:8206});
  assert.ok(reply.body.textContent.endsWith('tail next'));
  reading.context.put({...sample,status:'completed',text:'new final',total:9});
  assert.equal(reply.body.textContent,'new final');
  assert.equal(originalPrompt.hasAttribute('open'),false);
  choose(reading.document,'reply-limit','8192');
  // An in-flight folded sync can land just after an expansion loaded a partial page.
  const race = boot({});
  await race.flush();
  runInNewContext("card={key:'local',task:'t1'}",race.context);
  const growing = race.context.put({...sample,text:firstPage,total:8195});
  const beforeExpand = race.sent.length;
  growing.more.onclick();
  const respondMore = async text => {
    const call = race.sent.at(-1);
    assert.equal(call.params.arguments.action,'more');
    assert.equal(call.params.arguments.offset,8192);
    const chunk = {...sample,offset:8192,text,total:8192+text.length};
    race.deliver({jsonrpc:'2.0',id:call.id,result:{content:[{type:'text',text:JSON.stringify(chunk)}]}});
    await race.flush();
  };
  await respondMore('abc');
  race.context.put({...sample,delta:8192,text:'',total:8198});
  await respondMore('abcdef');
  assert.equal(growing.raw,firstPage+'abcdef');
  assert.equal(race.sent.length,beforeExpand+2);
  race.context.put({...sample,delta:8198,text:'g',total:8199});
  assert.equal(growing.raw,firstPage+'abcdefg');
  assert.equal(race.sent.length,beforeExpand+2);
  assert.equal(growing.more.hidden,true);
  assert.equal(root.hasAttribute('data-reduce-motion'), false);
  assert.ok(!root.style.getPropertyValue('--reading-size'));
  choose(card.document, 'text-size', '16px');
  choose(card.document, 'reduce-motion', 'always');
  assert.equal(root.style.getPropertyValue('--reading-size'), '16px');
  assert.equal(root.hasAttribute('data-reduce-motion'), true);
  toggle.checked = true;
  toggle.onchange();
  assert.equal(card.sent.length, sent);
  assert.equal(question.hasAttribute('open'), true);
  question.removeAttribute('open');
  card.context.put({ ...sample, progress: 'more' });
  assert.equal(question.hasAttribute('open'), false);
  const reopened = boot({}, storage);
  const restored = reopened.document.documentElement;
  assert.equal(restored.style.getPropertyValue('--reading-size'), '16px');
  assert.equal(restored.hasAttribute('data-reduce-motion'), true);
  choose(reopened.document, 'text-size', 'client');
  choose(reopened.document, 'reduce-motion', 'system');
  assert.ok(!restored.style.getPropertyValue('--reading-size'));
  assert.equal(restored.hasAttribute('data-reduce-motion'), false);
  const visible = reopened.context.put(sample).article.querySelector('details');
  const hidden = reopened.context.put({ ...sample, id: 'hidden', redacted: true, prompt: '私聊内容已隐藏' }, true).article.querySelector('details');
  assert.equal(visible.hasAttribute('open'), true);
  const setting = reopened.document.querySelector('#tones input');
  for (const open of [false, true]) {
    setting.checked = open;
    setting.onchange();
    assert.equal(visible.hasAttribute('open'), open);
    assert.equal(hidden.hasAttribute('open'), false);
  }

  let loads = 0;
  const load = host.context.loadRenderer;
  host.context.loadRenderer = () => { loads++; return load(); };
  // Progress and errors stay literal. The first real answer is already formatted.
  const row = host.context.put({ ...baseTurn, status: 'running', text: '', total: 0, progress: '**working**' });
  assert.equal(row.mode, 'plain');
  assert.equal(row.body.classList.contains('formatted'), false);
  assert.equal(row.body.textContent, '**working**');
  assert.equal(loads, 0);
  const streamText = text => host.context.put({ ...baseTurn, status: 'running', text, total: text.length });
  const prefix = '# Heading\n\n**streaming** `ok` [documentation](https://example.org)';
  streamText(prefix);
  assert.equal(row.mode, 'markdown');
  const heading = row.body.querySelector('h1');
  assert.equal(heading.textContent, 'Heading');
  assert.equal(row.body.querySelector('strong').textContent, 'streaming');
  assert.equal(row.body.querySelector('code').textContent, 'ok');
  assert.equal(row.body.querySelector('button.md-link'), null);
  assert.ok(row.body.querySelector('span.md-link.disabled'));
  const partial = prefix + '\n\n[Icon.cpp](file:///tmp/School%20Works/src/Icon';
  streamText(partial);
  assert.equal(row.body.querySelector('h1'), heading);
  assert.ok(!row.body.textContent.includes('file:///'));
  const linked = partial + '.cpp#L324)';
  streamText(linked);
  const ref = row.body.querySelector('button.file-ref');
  assert.equal(ref.textContent, 'Icon.cpp:324');
  assert.equal(ref.title, '/tmp/School Works/src/Icon.cpp:324');
  streamText(linked);
  assert.equal(row.body.querySelector('button.file-ref'), ref);
  const beforeClick = host.sent.length;
  ref.onclick({ isTrusted: false });
  assert.equal(host.sent.length, beforeClick);
  host.context.put({ ...baseTurn, status:'completed', text:linked, total:linked.length });
  assert.ok(row.body.querySelector('button.md-link'));
  assert.equal(loads, 1);
  // Code examples and currency do not initialize Temml. Complete inline math does.
  const formulas = boot({});
  await formulas.flush();
  let texLoads = 0, renders = 0;
  const loadTex = formulas.context.loadTex;
  formulas.context.loadTex = () => {
    texLoads++;
    const render = loadTex();
    return (...args) => { renders++; render(...args); };
  };
  const show = (id, text, status = 'completed', total = text.length) =>
    formulas.context.put({ ...baseTurn, id, status, text, total });
  const literal = show('example', '价格 $5 和 $10。示例 `$a_b$`\n\n```text\n$$a_b$$\n```');
  assert.ok(literal.body.textContent.includes('价格 $5 和 $10。'));
  assert.equal(literal.body.querySelector('code')?.textContent, '$a_b$');
  assert.equal(literal.body.querySelector('pre code')?.textContent, '$$a_b$$');
  assert.equal(literal.body.querySelector('math'), null);
  const first = '在 $f_{N/4}$ 处，\\(t=0\\)。\n\n$$\\frac{1}{';
  const rest = '4}$$\n\n\\[t=10\\,\\mu\\mathrm{s}\\]';
  assert.equal(texLoads, 0);
  const liveMath = show('formula', first, 'running').body.querySelector('math msub');
  assert.ok(liveMath);
  assert.equal(texLoads, 1);
  assert.equal(renders, 2);
  const sentBeforeMath = formulas.sent.length;
  const mathRow = show('formula', first, 'completed', first.length + rest.length);
  assert.equal(texLoads, 1);
  assert.equal(renders, 2);
  const firstSubscript = mathRow.body.querySelector('.inline-math math msub');
  assert.ok(firstSubscript);
  assert.equal(liveMath, firstSubscript);
  assert.equal(mathRow.body.querySelectorAll('.inline-math math').length, 2);
  formulas.context.moreText(mathRow, { ...baseTurn, id: 'formula', status: 'completed',
    text: rest, offset: first.length, total: first.length + rest.length });
  assert.equal(mathRow.body.querySelector('.inline-math math msub'), firstSubscript);
  assert.equal(mathRow.body.querySelectorAll('.equation math[display=block]').length, 2);
  assert.ok(mathRow.body.querySelector('.equation mfrac'));
  show('formula', first + rest);
  assert.equal(texLoads, 1);
  assert.equal(renders, 4);
  assert.ok(show('numeric', '$1/4$').body.querySelector('math'));
  const invalid = '$\\invalidcommand{x}$';
  const invalidRow = show('invalid', invalid + ' $\\href{https://example.com}{link}$ $\\includegraphics{https://example.com}$');
  assert.equal(invalidRow.body.querySelector('.inline-math code')?.textContent, invalid);
  assert.equal(invalidRow.body.querySelector('a,img,[href],[src]'), null);
  assert.equal(formulas.sent.length, sentBeforeMath);

  // Terminal turns render Markdown, CJK emphasis, tables, code blocks, footnotes and MathML.
  const mdSample = [
    '# 评审结论',
    '',
    '这是**中文重点**。行内公式 \\(x_i = a_b + c_d\\) 与 $y_1 = z_2$，参考[^1]。',
    '',
    '| 列 A | 列 B |',
    '| :--- | ---: |',
    '| [官方文档](https://example.com/docs) | [消息监听器](src/inline.html#L754-L768) |',
    '',
    '- [x] 已完成项',
    '- [ ] 待办项',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '$$a_1 + b_2 = c_3$$',
    '',
    '<script>alert(1)</script> [xss](javascript:alert(1)) ![图](https://example.com/x.png)',
    '',
    '[^1]: 脚注说明',
  ].join('\n');
  host.context.put({ ...baseTurn, status: 'completed', text: mdSample, total: mdSample.length });
  assert.equal(row.mode, 'markdown');
  assert.equal(row.body.classList.contains('formatted'), true);
  assert.equal(row.body.querySelector('h1')?.textContent, '评审结论');
  assert.equal(row.body.querySelector('strong')?.textContent, '中文重点');
  assert.ok(row.body.querySelector('.table-wrap table'));
  assert.equal(row.body.querySelector('th:last-child')?.style.textAlign, 'right');
  assert.equal(row.body.querySelector('.md-lang')?.textContent, 'js');
  assert.equal(row.body.querySelector('.md-code code')?.textContent, 'const x = 1;');
  assert.ok(row.body.querySelector('.inline-math math msub'));
  assert.ok(row.body.querySelector('.equation math msub'));
  assert.equal(row.body.querySelectorAll('.task .check').length, 2);
  assert.equal(row.body.querySelectorAll('.task .check.done').length, 1);
  assert.equal(row.body.querySelector('ol.notes li')?.textContent.includes('脚注说明'), true);
  // Security: no raw script/img/anchor elements, dangerous scheme stripped.
  assert.equal(row.body.querySelector('script'), null);
  assert.equal(row.body.querySelector('img'), null);
  assert.equal(row.body.querySelector('a'), null);
  assert.ok(row.body.textContent.includes('图片 · 图'));
  const pathRef = row.body.querySelector('button.file-ref');
  assert.equal(pathRef?.textContent, '消息监听器 · inline.html:754–768');
  assert.equal(pathRef?.title, 'src/inline.html:754');

  // Identical sync must not rebuild DOM nodes.
  const h1Ref = row.body.querySelector('h1');
  host.context.put({ ...baseTurn, status: 'completed', text: mdSample, total: mdSample.length });
  assert.equal(row.body.querySelector('h1'), h1Ref);

  // External link uses ui/open-link only on trusted click.
  const linkBtn = row.body.querySelector('button.md-link');
  assert.equal(linkBtn?.title, 'https://example.com/docs');
  const beforeLink = host.sent.length;
  linkBtn.onclick({ isTrusted: false });
  assert.equal(host.sent.length, beforeLink);
  linkBtn.onclick({ isTrusted: true });
  assert.equal(host.sent.length, beforeLink + 1);
  assert.equal(host.sent.at(-1).method, 'ui/open-link');
  assert.deepEqual(host.sent.at(-1).params, { url: 'https://example.com/docs' });
  host.deliver({ jsonrpc: '2.0', id: host.sent.at(-1).id, result: { isError: true } });
  await host.flush();
  assert.match(host.document.getElementById('note').textContent, /未能打开链接/);

  // Host without openLinks degrades external links to non-button spans.
  assert.equal(loads, 1);
  const noLinkHost = boot({});
  await noLinkHost.flush();
  const r2 = noLinkHost.context.put({ ...baseTurn, id: 't2', status: 'completed', text: '[文档](https://example.com/docs)', total: 31 });
  assert.equal(r2.body.querySelector('button.md-link'), null);
  assert.equal(r2.body.querySelector('span.md-link.disabled')?.title, 'https://example.com/docs');

  // Pagination: split fenced code + surrogate pair across chunk boundary, preserve expanded text on sync.
  const full = '```ts\nconst ok = "🎉";\n```\n结束';
  const splitAt = full.indexOf('🎉') + 1; // intentionally splits UTF-16 surrogate pair
  const part1 = full.slice(0, splitAt);
  const part2 = full.slice(splitAt);
  const paged = host.context.put({ ...baseTurn, id: 't3', status: 'completed', text: part1, total: full.length, offset: 0 });
  assert.equal(paged.more.hidden, false);
  assert.equal(paged.more.textContent, '继续展开 · 已显示 ' + Math.floor(part1.length * 100 / full.length) + '%');
  host.context.moreText(paged, { ...baseTurn, id: 't3', status: 'completed', text: part2, total: full.length, offset: part1.length });
  assert.equal(paged.more.hidden, true);
  assert.equal(paged.raw, full);
  assert.equal(paged.body.querySelector('.md-code code')?.textContent, 'const ok = "🎉";');
  assert.ok(paged.body.textContent.includes('结束'));
  // Subsequent sync returning only page 1 must preserve expanded full reply.
  host.context.put({ ...baseTurn, id: 't3', status: 'completed', text: part1, total: full.length, offset: 0 });
  assert.equal(paged.raw, full);
  assert.equal(paged.more.hidden, true);

  // Truncated URL across pagination boundary must stay non-clickable until full text loads.
  const splitLinkFull = '查看 [文档](https://example.com.org/docs?a=1&b=2) 说明';
  const domainSplit = splitLinkFull.indexOf('.org');
  const truncated = host.context.put({
    ...baseTurn, id: 't5', status: 'completed',
    text: splitLinkFull.slice(0, domainSplit), total: splitLinkFull.length, offset: 0,
  });
  assert.equal(truncated.more.hidden, false);
  assert.equal(truncated.body.querySelector('button.md-link'), null);
  host.context.moreText(truncated, {
    ...baseTurn, id: 't5', status: 'completed',
    text: splitLinkFull.slice(domainSplit), total: splitLinkFull.length, offset: domainSplit,
  });
  assert.equal(truncated.more.hidden, true);
  const fullLinkBtn = truncated.body.querySelector('button.md-link');
  assert.equal(fullLinkBtn?.title, 'https://example.com.org/docs?a=1&b=2');
  const beforeFullClick = host.sent.length;
  fullLinkBtn.onclick({ isTrusted: true });
  assert.equal(host.sent.length, beforeFullClick + 1);
  assert.deepEqual(host.sent.at(-1).params, { url: 'https://example.com.org/docs?a=1&b=2' });

  // Failed turn with partial text renders Markdown body and plain-text error separately.
  const failed = host.context.put({ ...baseTurn, id: 't4', status: 'failed', text: '**已产出部分**', total: 10, error: '<raw error>' });
  assert.equal(failed.body.querySelector('strong')?.textContent, '已产出部分');
  assert.equal(failed.errorEl.hidden, false);
  assert.equal(failed.errorEl.textContent, '<raw error>');
});


test('new tasks honor inline defaults, explicit overrides and resume inheritance', async () => {
  const dir=await mkdtemp(join(tmpdir(),'inline-default-'));
  const client=new Client({name:'inline-default',version:'1'});
  const defaults=join(dir,'defaults.json');
  const config=JSON.stringify({default:false,providers:{antigravity:'inline'}});
  try {
    await writeFile(defaults,config);
    await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('dist/server.js')],
      env:{...process.env,AI_COLLAB_STATE_DIR:dir,AI_COLLAB_MODEL_POLICY_FILE:await fixturePolicy(dir),
        AI_COLLAB_VIEW_DEFAULTS_FILE:defaults,AI_COLLAB_AGY_BIN:resolve('test/fixtures/fake-provider.mjs')}}));
    const call=async(name,args)=>{
      const reply=await client.callTool({name,arguments:args});
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    const settings=async()=>(await call('get_collaboration_guidance',{topic:'delivery'})).delivery.default_views;
    const launch={provider:'antigravity',cwd:dir,model:'fixture-model',prompt:'review',inherit_model_config:false};
    assert.deepEqual(await settings(),{codex:false,claude:false,antigravity:'inline',dsh:false});
    const started=await call('start_task',launch);
    assert.equal(started.view,'inline');
    assert.match(started.view_hint,/show_collaboration/);
    assert.equal(started.view_url,undefined);
    const card=await call('show_collaboration',{task_id:started.task_id});
    assert.equal(card.task_id,started.task_id);
    assert.equal((await call('get_task',{task_id:started.task_id,wait_until_done:true})).status,'completed');
    const off=await call('start_task',{...launch,view:false,wait_until_done:true});
    assert.equal(off.view,undefined);
    assert.equal(off.view_hint,undefined);
    assert.equal(off.view_url,undefined);
    assert.equal(await readFile(defaults,'utf8'),config);
    await writeFile(defaults,JSON.stringify({default:'inline',providers:{antigravity:false,claude:'native'}}));
    assert.deepEqual(await settings(),{codex:'inline',claude:'native',antigravity:false,dsh:'inline'});
    // Simulate a long gap without holding a live watch or sleeping for 35 seconds.
    const path=join(dir,started.task_id,'task.json');
    const previous=JSON.parse(await readFile(path,'utf8'));
    previous.finishedAt=new Date(Date.now()-36000).toISOString();
    await writeFile(path,JSON.stringify(previous));
    const resume=await call('continue_task',{task_id:started.task_id,prompt:'follow up',wait_until_done:true});
    assert.equal(resume.status,'completed');
    assert.equal(resume.view,'inline');
    assert.match(resume.view_hint,/may be paused.*show_collaboration once/);
    assert.equal(resume.inlineMayBePaused,undefined);
    const remounted=await call('show_collaboration',{task_id:resume.task_id});
    assert.equal(remounted.task_id,resume.task_id);
    assert.equal((await call('get_task',{task_id:remounted.task_id,details:true})).route.conversation_id,started.task_id);
    const changed=await call('continue_task',{task_id:resume.task_id,prompt:'background',view:false,wait_until_done:true});
    assert.equal(changed.status,'completed');
    assert.equal(changed.view,undefined);
    assert.equal(changed.view_hint,undefined);
  } finally {await client.close();await rm(dir,{recursive:true,force:true})}
});
