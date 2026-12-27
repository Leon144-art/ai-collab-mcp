import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { parseHTML } from 'linkedom/worker';
import { cardTemplate, localize } from '../scripts/ui-templates.mjs';

const source = async name => localize(await readFile(new URL('../src/' + name, import.meta.url), 'utf8'));
const [inline, composer, helper] = await Promise.all([cardTemplate().then(html=>localize(html)),source('composer.html'),source('send-grace.js')]);
const turn = { root:'one', id:'t1', round:1, status:'completed', meta:{}, provider:'codex', canSend:true };
const trusted = { isTrusted:true };

// Exercise the editors' real click, keyboard and request paths with a virtual clock.
function editor(kind, patch = {}) {
  const card = kind === 'inline';
  const { document, Event } = parseHTML(card ? inline :
    '<html><body><span class="readonly"></span>' + composer + '</body></html>');
  const el = selector => document.querySelector(selector);
  function wireSelect(select) {
    let value = select.options[0]?.value;
    Object.defineProperties(select, {
      value:{get:() => value, set:v => { value = v; }},
      selectedOptions:{get:() => [...select.options].filter(o => o.value === value)},
    });
  }
  for (const select of document.querySelectorAll('select')) wireSelect(select);
  const create = document.createElement.bind(document);
  document.createElement = (tag,...args) => {
    const element = create(tag,...args);
    if (tag === 'select') wireSelect(element);
    return element;
  };
  let now = 0, serial = 0;
  const timers = new Map(), sent = [], events = {};
  const ctx = createContext({
    document, el, key:'key', current:'one', names:{}, sessions:document.createElement('select'),
    stream:{readyState:1,addEventListener(){}}, node:tag => document.createElement(tag),
    presentation:{modelLabel:x => x,inlineIdleMs:35000}, parent:{postMessage:m => sent.push(structuredClone(m))},
    matchMedia:() => ({matches:true,addEventListener(){}}), ResizeObserver:class { observe(){} },
    addEventListener:(name, fn) => { events[name] = fn; },
    performance:{now:() => now},
    setTimeout(fn, ms) { timers.set(++serial,{at:now+ms,fn}); return serial; },
    clearTimeout:id => timers.delete(id),
    fetch(url, init) { sent.push(JSON.parse(init.body)); return new Promise(() => {}); },
    onTurn:null, task:{...turn,...patch},
  });
  const run = code => runInContext(code,ctx);
  run(el('script').textContent.replace('/* send-grace */', () => helper));
  if (card) {
    run(`card={task:task.id,key:'key'};current=task;form.hidden=false;
      caps={updateModelContext:{text:{}},message:{text:{}}};preview={blocked:false};updateRoute()`);
    sent.length = 0; // Discard ui/initialize.
  } else ctx.onTurn(ctx.task);
  const input = el('textarea'), submit = el(card ? 'form button' : '#submit');
  const edit = text => { input.value = text; input.dispatchEvent(new Event('input')); };
  edit('改一下');
  return {
    el, run, ctx, sent, events, input, submit, edit, start:() => submit.onclick(trusted),
    key(key, flags) {
      input.dispatchEvent(Object.assign(new Event('keydown',{bubbles:true,cancelable:true}),trusted,{key},flags));
    },
    mode(value) { el('#mode').value = value; el('#mode').onchange(); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const [id,next] = [...timers].sort((a,b) => a[1].at-b[1].at)[0] || [];
        if (!next || next.at > end) break;
        timers.delete(id); now = next.at; next.fn();
      }
      now = end;
    },
  };
}

for (const kind of ['inline','composer']) {
  test(kind + ' keeps the draft local until five seconds, even with repeated clicks', () => {
    const page = editor(kind);
    page.start();
    page.advance(1200);
    page.start();
    page.advance(3799);
    assert.equal(page.sent.length,0);
    assert.match(page.el('#send-delay').textContent,/^1 /);
    page.advance(1);
    page.el('#send-now').onclick(trusted);
    page.advance(5000);
    assert.equal(page.sent.length,1);
    const data = kind === 'inline' ? page.sent[0].params.arguments : page.sent[0];
    assert.equal(data.action,'send');
    assert.equal(data.prompt,'改一下');
    assert.equal(data.task || data.target.taskId,'t1');
  });

  test(kind + ' handles undo, IME, edits, pagehide and immediate send without duplicates', () => {
    const page = editor(kind);
    page.submit.onclick({isTrusted:false});
    for (const flags of [{},{ctrlKey:true,isComposing:true},{metaKey:true,repeat:true}]) page.key('Enter',flags);
    assert.ok(page.el('#send-grace').hidden);
    page.key('Enter',{metaKey:true});
    assert.ok(!page.el('#send-grace').hidden);
    page.advance(4999);
    page.key('Escape');
    assert.ok(page.el('#send-grace').hidden);
    assert.equal(page.input.value,'改一下');
    page.start();
    page.el('#send-undo').onclick(trusted);
    page.start();
    page.events.pagehide();
    page.start();
    page.edit('保留草稿');
    page.advance(6000);
    assert.equal(page.sent.length,0);
    assert.equal(page.input.value,'保留草稿');
    page.key('Enter',{ctrlKey:true});
    page.el('#send-now').onclick({isTrusted:false});
    assert.equal(page.sent.length,0);
    page.el('#send-now').onclick(trusted);
    assert.equal(page.sent.length,1);
    page.advance(6000);
    assert.equal(page.sent.length,1);
  });
}

test('inline cancels on route, task, capability, status or lifecycle changes', () => {
  for (const change of [
    "to.value='a';to.onchange()", "reply.value='none';reply.onchange()", "current.id='t2'",
    'current.canSteer=false;updateRoute()', "current.status='completed';updateRoute()",
    'current.busy=true;updateRoute()', 'current.canSend=false', 'teardown()',
  ]) {
    const page = editor('inline',{status:'running',canSteer:true});
    page.start();
    assert.ok(!page.el('#send-grace').hidden);
    page.run(change);
    page.advance(6000);
    assert.equal(page.sent.length,0,change);
    assert.equal(page.input.value,'改一下');
    assert.ok(page.el('#send-grace').hidden);
  }
  const replay = editor('inline');
  replay.run('replay={};');
  replay.start();
  replay.submit.onclick = null;
  replay.key('Enter',{metaKey:true});
  assert.ok(replay.el('#send-grace').hidden);
});

test('inline rechecks steering without invalidating matching streaming progress', () => {
  const page = editor('inline',{status:'running',canSteer:true});
  page.start();
  page.advance(3000);
  page.run("current.progress='streaming';updateRoute()");
  page.advance(2000);
  assert.equal(page.sent.length,1);
  assert.equal(page.sent[0].params.arguments.steer,true);
  assert.equal(page.sent[0].params.arguments.task,'t1');
});

test('a card saves changes without a message, serializes clicks and can undo while collapsed',async()=>{
  const page=editor('inline',{status:'running',canSteer:true,permissions:{provider:'codex',context:'clean',
    nativeShell:true,access:'read-only',current:['web_search'],tools:['web_search'],available:['web_search','shell'],
    domains:[],nextDomains:[],draft:{}}});
  page.edit('');
  page.run(`to.value='b';reply.value='b';showPermissions(task);permissions.open=true;permissions.ontoggle();updateRoute()`);
  assert.equal(page.el('#permissions').hidden,false);
  assert.equal(page.sent.length,0);
  page.run(`const writes=[],acks=[];
    eventCall=(action,fields)=>new Promise(done=>{writes.push({action,...fields});acks.push(done)});
    function change(name,value){
      const target=choices.querySelector('[name='+name+']');target.value=value;choices.oninput({target});
    }
    change('access','workspace-write');change('permission_scope','session')`);
  const log=()=>JSON.parse(page.run('JSON.stringify(writes)'));
  const ack=async id=>{page.run("acks.shift()({draft_id:'"+id+"'})");await new Promise(resolve=>setImmediate(resolve))};
  assert.deepEqual(log(),[{task:'t1',action:'configure',permissions:{access:'workspace-write',permission_scope:'turn'}}]);
  await ack('v1');
  assert.deepEqual(log()[1],{task:'t1',action:'configure',draft_id:'v1',permissions:{access:'workspace-write',permission_scope:'session'}});
  await ack('v2');
  page.el('#permissions').open=false;
  assert.match(page.el('#saved-permissions span').textContent,/已保存.*从下一轮起沿用/);
  page.el('#saved-permissions button').click();
  assert.deepEqual(log()[2],{task:'t1',action:'configure',draft_id:'v2'});
  await ack('v3');
  assert.ok(page.el('#saved-permissions').hidden);
  assert.equal(page.el('[name=access]').value,'read-only');
  assert.equal(page.sent.length,0);
});

test('legacy permission panel edits cancel the countdown and travel only with a new recipient turn',()=>{
  const page=editor('inline',{permissions:{provider:'codex',context:'clean',nativeShell:true,access:'read-only',
    current:['web_search'],tools:['web_search'],available:['web_search','shell'],domains:[],nextDomains:[]}});
  page.run("to.value='b';reply.value='b';showPermissions(task);permissions.open=true;permissions.ontoggle();updateRoute()");
  const change=(name,value)=>{
    const target=page.el('[name='+name+']');
    if(typeof value==='boolean')target.checked=value;
    else target.value=value;
    page.el('#choices').oninput({target});
  };
  page.start();
  change('access','workspace-write');
  page.advance(5000);
  assert.equal(page.sent.length,0);
  change('web_search',false);
  change('permission_scope','session');
  page.el('#permissions').open=false;
  assert.match(page.el('#permissions summary span').textContent,/可读写.*关闭.*后续沿用/);
  page.start();
  page.advance(5000);
  assert.equal(page.sent.length,1);
  assert.deepEqual(page.sent[0].params.arguments.permissions,{access:'workspace-write',capabilities:[],permission_scope:'session'});
});

test('inline holds host-only messages and sends nothing to the recipient', () => {
  const page = editor('inline');
  page.run("to.value='a';to.onchange()");
  page.start();
  page.advance(4999);
  assert.equal(page.sent.length,0);
  page.advance(1);
  assert.deepEqual(page.sent.map(m => m.method),['ui/message']);
});

test('composer preserves steering, queue and private routing and never converts between turns', () => {
  const running = {status:'running',meta:{canSteer:true}};
  for (const [mode,patch,action] of [
    ['send',running,'steer'],['direct',running,'queue'],['direct',{},'send'],['send',{status:'running'},'queue'],
  ]) {
    const page = editor('composer',patch);
    page.mode(mode);
    page.start();
    page.advance(4999);
    assert.equal(page.sent.length,0);
    page.advance(1);
    assert.equal(page.sent[0].action,action);
    assert.equal(page.sent[0].prompt,'改一下');
    if (action !== 'steer') assert.equal(page.sent[0].direct,mode === 'direct');
  }
  for (const change of [
    "onTurn({...task,status:'completed'})", 'onTurn({...task,meta:{}})',
    "onTurn({...task,id:'t2',round:2})", "mode.value='direct';mode.onchange()",
    "current='two';onTurn({...task,root:'two',id:'b'})", 'stream.readyState=0',
  ]) {
    const page = editor('composer',running);
    page.start();
    page.run(change);
    page.advance(5000);
    assert.equal(page.sent.length,0,change);
    assert.equal(page.run("drafts.get('one').text"),'改一下');
  }
  const long = editor('composer',running);
  long.edit('字'.repeat(4001));
  long.start();
  assert.ok(long.el('#send-grace').hidden);
});

test('notify cancels the whole send if a selected conversation advances', () => {
  const page = editor('composer');
  page.ctx.onTurn({...turn,root:'two',id:'b'});
  page.mode('notify');
  for (const box of page.el('#recipients').querySelectorAll('input')) { box.checked = true; box.onchange(); }
  page.start();
  page.advance(4999);
  assert.equal(page.sent.length,0);
  page.ctx.onTurn({...turn,root:'two',id:'c',round:2});
  page.advance(1);
  assert.equal(page.sent.length,0);
  assert.ok(page.el('#send-grace').hidden);
  page.start();
  page.advance(5000);
  assert.deepEqual(page.sent,[{action:'notify',targets:[{conversationId:'one',taskId:'t1',round:1}],prompt:'改一下'}]);
});

test('new session uses the same grace period and checks the destination and model before launch',async ()=>{
  const page=editor('composer');
  const [markup,script]=(await source('session-panel.html')).split('<script>');
  const doc=page.ctx.document;
  doc.body.insertAdjacentHTML('beforeend',markup);
  const dialog=page.el('#session-panel');
  dialog.open=true;
  page.el('#independent').hidden=false;
  const input=page.el('#new-message'),submit=page.el('#start-independent'),model=page.el('#new-model');
  for(const id of ['new-model','new-effort','new-policy','new-access']){
    Object.defineProperty(page.el('#'+id),'value',{value:'initial',writable:true});
  }
  input.value='第一条消息';
  // Enter the ready state without making a model-discovery request.
  page.run(script.split('</script>')[0].replace('let selected, options, working=false, ready=false',
    'let selected=task, options, working=false, ready=true'));
  input.oninput();
  submit.onclick(trusted);
  page.advance(4999);
  assert.equal(page.sent.length,0);
  page.el('#new-send-undo').onclick(trusted);
  assert.equal(input.value,'第一条消息');
  submit.onclick(trusted);
  model.value='other';
  page.advance(5000);
  assert.equal(page.sent.length,0);
  submit.onclick(trusted);
  page.advance(5000);
  assert.equal(page.sent.length,1);
  assert.equal(page.sent[0].action,'new');
  assert.equal(page.sent[0].choice.model,'other');
  assert.equal(page.sent[0].choice.prompt,input.value);
});

test('permission dialog accepts one trusted action, escapes paths and keeps the credential out of the DOM',async()=>{
  const page=editor('inline');
  const dialog=page.el('#approval'), allow=page.el('#allow'), deny=page.el('#deny');
  dialog.showModal=()=>{dialog.open=true};
  dialog.close=()=>{dialog.open=false};
  page.run(`showApproval({token:'opaque',text:'sample',expires:Date.now()+90000,recipient:'model',
    cwd:'/workspace',paths:[{directory:true,path:'/example/<b>data</b>'}]},task.id)`);
  assert.equal(dialog.open,true);
  assert.equal(dialog.querySelector('b'),null);
  assert.equal(dialog.querySelector('code').textContent,'/example/<b>data</b>');
  assert.ok(!dialog.outerHTML.includes('opaque'));
  await allow.onclick({isTrusted:false});
  assert.equal(page.sent.length,0);
  void allow.onclick(trusted);
  void deny.onclick(trusted);
  assert.equal(page.sent.length,1);
  assert.deepEqual(page.sent[0].params.arguments,{key:'key',task:'t1',action:'allow',token:'opaque'});
  page.run('showApproval()');
  assert.equal(dialog.open,false);
  assert.ok(!dialog.textContent.includes('/example'));
});

test('permission dialog combines high-impact changes and resets for ordinary reads',()=>{
  const page=editor('inline');
  const dialog=page.el('#approval'),deny=page.el('#deny'),allow=page.el('#allow');
  let opens=0,focused=false;
  dialog.showModal=()=>{opens++;dialog.open=true};
  dialog.close=()=>{dialog.open=false};
  deny.focus=()=>{focused=true};
  const show = "showApproval({token:'decision',expires:Date.now()+90000,recipient:'codex',cwd:'/workspace',"+
    "warning:{title:'Enable Auto?',items:[{icon:'files',name:'Files',detail:'<em>write</em>'},"+
    "{icon:'globe',name:'Network',detail:'send data'}],note:'Scope risk'}},task.id)";
  page.run(show);
  page.run(show);
  assert.equal(opens,1);
  assert.ok(focused);
  assert.equal(dialog.querySelectorAll('.risks li').length,2);
  assert.equal(dialog.querySelector('em'),null);
  assert.ok(!dialog.outerHTML.includes('decision'));
  void allow.onclick(trusted);
  void allow.onclick(trusted);
  assert.equal(page.sent.length,1);
  assert.equal(page.sent[0].params.arguments.action,'allow');
  page.run("showApproval();showApproval({token:'next',text:'Read file',expires:Date.now()+90000},task.id)");
  assert.equal(opens,2);
  assert.equal(dialog.classList.contains('warn'),false);
  assert.equal(dialog.querySelector('svg'),null);
  assert.equal(dialog.querySelector('.risks'),null);
  assert.ok(!dialog.textContent.includes('Scope risk'));
  dialog.oncancel({...trusted,preventDefault(){}});
  assert.equal(page.sent[1].params.arguments.action,'deny');
});

test('one-click stop cancels send grace, binds the pressed turn and waits for the worker',async()=>{
  const page=editor('inline',{status:'running',canStop:true});
  const stop=page.el('#stop-turn');
  page.run('showStop(current)');
  assert.equal(stop.hidden,false);
  await stop.onclick({isTrusted:false});
  stop.onpointerdown();
  page.run("current={...current,id:'t2',round:2};showStop(current)");
  await stop.onclick({...trusted,detail:1});
  assert.equal(page.sent.length,0);
  page.start();
  stop.onpointerdown();
  void stop.onclick({...trusted,detail:1});
  void stop.onclick(trusted);
  page.advance(5000);
  assert.equal(page.sent.length,1);
  assert.equal(page.sent[0].params.name,'inline_message');
  assert.deepEqual(page.sent[0].params.arguments,{key:'key',task:'t2',action:'stop'});
  assert.equal(page.el('#state').textContent,'正在停止');
  assert.equal(stop.disabled,true);
  assert.ok(page.el('#send-grace').hidden);
  page.run("current={...current,canStop:false,status:'cancelled'};showStop(current);updateRoute()");
  assert.ok(stop.hidden);
  assert.match(page.el('#note').textContent,/已停止.*不会回滚/);
  page.run("current={...current,status:'running',id:'t3',canStop:true};replay={};showStop(current)");
  assert.ok(stop.hidden);
});

test('routing hints separate initiator context, immediate replies and the recipient queue',()=>{
  const page=editor('inline');
  const text=()=>page.el('#note').textContent;
  page.run("senderName='Gemini';receiverName='GPT';to.value='ab';reply.value='b';updateRoute()");
  assert.match(text(),/Gemini.*下次.*不会实时监督/);
  page.run("reply.value='a';updateRoute()");
  assert.match(text(),/Gemini.*回答.*下轮公开请求/);
  assert.doesNotMatch(text(),/不会实时监督/);
  page.run("reply.value='none';updateRoute()");
  assert.match(text(),/不启动模型.*GPT.*公开请求.*Gemini/);
  page.run("current={...current,status:'running'};updateRoute()");
  assert.match(text(),/本轮成功后.*下轮公开请求.*GPT.*Gemini.*不会实时监督或叫停/);
  page.run("to.value='b';reply.value='b';updateRoute()");
  assert.ok(!text().includes('Gemini'));
});
