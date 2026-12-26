import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom/worker';
import { Harness, messageText } from '../.test-dist/harness.js';
import { invocation, parseEvent } from '../.test-dist/providers/index.js';
import { renderMessage } from '../dist/view-markdown.js';

const page = await readFile(new URL('../dist/viewer.html', import.meta.url), 'utf8');
const { document } = parseHTML(page);
// The headless DOM omits compatMode. The delivered document requests standards mode.
assert.match(page, /^<!doctype html>/i);
Object.defineProperty(document, 'compatMode', { value: 'CSS1Compat' });
globalThis.document = document;
const button = () => document.createElement('button');
function body(text) {
  const result = document.createElement('div');
  renderMessage(result, text, {
    block: (_label, code) => {
      const wrap = document.createElement('div'), pre = document.createElement('pre');
      pre.textContent = code;
      wrap.append(pre);
      return wrap;
    },
    copyButton: button,
  });
  return result;
}

async function settled(check) {
  const end = performance.now() + 3000;
  while (!check() && performance.now() < end) await tick();
  assert.ok(check(), 'asynchronous renderer did not settle');
}

test('CJK emphasis, nested structure, tables, checklists, links and footnotes render without executing supplied HTML', () => {
  const result = body(`# 小结

这是**重点，**接着 _斜体_ 和 ~~删除~~。

> 引用
>
> 1. 第一项
> 2. 第二项

- [x] 已完成
- [ ] 继续

|项目|结果|
|---|---:|
|容量|5<br>6|

[文档](https://example.org) [^note]

![不自动加载](https://example.org/image.png)
<img src=x onerror=alert(1)> [危险](javascript:alert(1))

[^note]: 脚注`);
  for (const tag of ['h1','strong','em','s','blockquote ol','li.task .done','table td br','ol.notes']) assert.ok(result.querySelector(tag), tag);
  assert.equal(result.querySelector('strong').textContent, '重点，');
  assert.equal(result.querySelectorAll('.task').length, 2);
  assert.equal(result.querySelector('a').rel, 'noopener noreferrer');
  assert.ok(!result.querySelector('img,script,iframe,a[href^="javascript:"]'));
  assert.ok(result.textContent.includes('<img src=x onerror=alert(1)>'));
});

test('local file citations stay compact across formats and never become external navigations', () => {
  const rendered = body([
    '[Icon.cpp](file:///tmp/School%20Works/Icon.cpp#L324)',
    '[source](src/demo.cc#L10-L15)', '[a](<./src/示例 A.ts:9:2>)',
    '[b](/project/test.js:81)', '[c](file:///C:/project/y.h#L5C4)',
    '<file://localhost/tmp/notes.md>', 'file:///tmp/foo.py#L2', 'src/raw.cpp:8',
    '[d](vscode://file/tmp/project/name.cs:45:6)', '[e](cursor://file/tmp/hello.cc:6)',
    '[site](https://example.org/demo.cc#L5)', '`file:///tmp/literal.cpp`',
    '[blocked](javascript:alert(1)) [remote](file://remote/server.cpp)',
  ].join('\n\n'));
  assert.deepEqual([...rendered.querySelectorAll('button.file-ref')].map(b=>b.title), [
    '/tmp/School Works/Icon.cpp:324','src/demo.cc:10','./src/示例 A.ts:9:2',
    '/project/test.js:81','C:/project/y.h:5:4','/tmp/notes.md','/tmp/foo.py:2','src/raw.cpp:8',
    '/tmp/project/name.cs:45:6','/tmp/hello.cc:6',
  ]);
  assert.ok(rendered.textContent.includes('Icon.cpp:324'));
  assert.ok(rendered.textContent.includes('demo.cc:10–15'));
  assert.ok(!rendered.textContent.includes('School%20Works'));
  assert.equal(rendered.querySelector('code').textContent, 'file:///tmp/literal.cpp');
  assert.deepEqual([...rendered.querySelectorAll('a')].map(a=>a.href), ['https://example.org/demo.cc#L5']);
});

test('four math delimiters, independent environments, literal money, escaped dollars and syntax-highlighted code', async () => {
  const result = body(String.raw`从 $a_1$ 到 \(b^2\)，以及 $2 x$。价格 $5 和 $12.50。 \$3。

$$
\frac{1}{2}
$$

\[\sqrt{1+x}\]

\begin{align}
a&=b\\
c&=d
\end{align}

~~~python
print("**literal** $x$ <tag>")
~~~
` + '\n`$x$`');
  await settled(() => result.querySelectorAll('math').length === 6 && !!result.querySelector('pre span'));
  for (const tag of ['msub','msup','mfrac','msqrt','mtable']) assert.ok(result.querySelector(tag), tag);
  assert.equal(result.querySelector('pre').textContent, 'print("**literal** $x$ <tag>")');
  assert.equal(result.querySelector('code').textContent, '$x$');
  assert.ok(result.textContent.includes('价格 $5 和 $12.50。 $3。'));
  const bad = body(String.raw`行内 $\notARealCommand{x}$，\(\href{javascript:alert(1)}{click}\) 与未闭合 $x`);
  await settled(() => !!bad.querySelector('.unparsed'));
  assert.equal(bad.querySelector('a'), null);
  assert.ok(bad.textContent.includes('未闭合 $x'));
  assert.ok(bad.textContent.includes('\\notARealCommand'));
});

test('native traces preserve the exact bridge framing and merge tools without exposing hidden blocks or environment', () => {
  const settings = { codexBin: 'codex', claudeBin: 'claude', antigravityBin: 'agy' };
  for (const provider of ['codex', 'claude', 'antigravity']) {
    const task = { provider, prompt: '请求', context: 'a\n\nb', sessionName: '试验', contextMode: 'clean', access: 'read-only', cwd: '/tmp', captureDetails: true };
    const command = invocation(task, settings);
    const harness = new Harness(task, command);
    const wire = provider === 'antigravity' ? JSON.parse(command.input).message.content : command.input;
    assert.equal(messageText(task, task.trace), wire);
    assert.equal(task.trace.env, undefined);
    const events = {
      codex: [
        { type: 'item.started', item: { type: 'command_execution', id: 'i', command: 'echo OK' } },
        { type: 'item.completed', item: { type: 'command_execution', id: 'i', exit_code: 0, aggregated_output: 'OK' } },
      ],
      claude: [
        { type: 'assistant', message: { content: [
          { type: 'thinking', thinking: 'never-send' }, { type: 'tool_use', name: 'Read', id: 'i', input: { path: 'x', token: 'never-send' } },
        ] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'i', content: 'OK' }] } },
      ],
      antigravity: ['ACTIVE', 'DONE'].map(state => ({ event: 'step_update', step_update: {
        state, step_index: 0, step_type: 'tool', tool_name: 'read_file', text: 'never-send',
        tool_info: state === 'ACTIVE' ? { parameters: { Path: 'x' } } : { output: 'OK' },
      } })),
    };
    for (const [index, event] of events[provider].entries()) harness.record(parseEvent(provider, JSON.stringify(event)).tools, 40 + index * 15);
    const [call] = task.trace.tools;
    assert.equal(task.trace.tools.length, 1);
    assert.equal(call.status, 'completed');
    assert.ok(call.input);
    assert.equal(call.output, 'OK');
    assert.equal(call.finishedMs - call.atMs, 15);
    assert.ok(!JSON.stringify(task.trace).includes('never-send'));
  }
  const task = { captureDetails: false, prompt: 'text' };
  const h = new Harness(task, { command: 'test', args: ['not-retained'] });
  h.record([{ name: 'tool', status: 'reported', input: 'private', output: 'private' }], 0);
  assert.equal(h.trace.tools[0].input, undefined);
  assert.equal(h.trace.args, undefined);
  assert.equal(messageText(task, { before: true, injection: 'old' }), 'old\n\ntext');
  const detailed = new Harness({ captureDetails: true }, { command: 'test', args: [] });
  detailed.record([{ id: '0', status: 'running', input: '{"password":"do-not-display"}\nTOKEN=do-not-display' }], 0);
  assert.ok(!detailed.trace.tools[0].input.includes('do-not-display'));
  for (let i = 0; i < 135; i++) detailed.record([{ id: String(i), status: 'completed', output: 'x'.repeat(20000) }], i);
  assert.ok(detailed.trace.tools[0].truncated);
  assert.equal(detailed.trace.tools.length, 128);
  assert.equal(detailed.trace.omitted, 7);
  assert.ok(detailed.trace.tools.reduce((n, row) => n + (row.output?.length ?? 0), 0) <= 256 * 1024);
});

test('open disclosures persist across tool updates, font changes and full answers; clipboard keeps the source', async () => {
  const q = selector => document.querySelector(selector);
  const selector = q('#sessions');
  Object.defineProperties(selector, { value: { value:'', writable:true }, length: { get() { return this.children.length; } } });
  let feed, clipboard;
  const requests = [];
  class Source {
    constructor() { feed = this; this.handlers = {}; }
    addEventListener(event, fn) { this.handlers[event] = fn; }
    send(event, data) { this.handlers[event]({ data: JSON.stringify(data) }); }
  }
  const script = q('script').textContent.replace("import('/view-markdown.js')", 'Promise.resolve({renderMessage})');
  runInNewContext(script, {
    async fetch(url, options) {
      requests.push([url,options.headers.Authorization]);
      return {ok:true,json:async()=>({entries:[{action:'读取',path:'sample.md',tool:'Read',status:'completed'}]})};
    },
    document, renderMessage, EventSource: Source, location: { hash: '#' + 'a'.repeat(32) },
    navigator: { clipboard: { writeText: async text => { clipboard = text; } } },
    requestAnimationFrame() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    scrollY: 0, innerHeight: 800, addEventListener() {}, setTimeout() {}, clearTimeout() {},
  });
  feed.onopen();
  feed.send('appearance', { fontSize:14, codeSize:12, light:{ui:'PingFang SC'} });
  assert.equal(document.documentElement.style.getPropertyValue('--text-size'), '14px');
  const font = q('#font-size');
  font.value = '11'; font.oninput({ target: font });
  feed.send('appearance', { fontSize:15, codeSize:12 });
  assert.equal(document.documentElement.style.getPropertyValue('--text-size'), '11px');
  const follow = q('#follow');
  follow.checked = true; follow.onchange({ target:follow });
  assert.equal(document.documentElement.style.getPropertyValue('--text-size'), '15px');
  const t = { id:'a', root:'a', round:1, name:'审稿', model:'gemini-demo', provider:'antigravity', question:'**问题**',
    time:new Date().toISOString(), status:'running', trace:{source:'captured',injection:'调度规则',input:'原始输入'} };
  feed.send('turn', t);
  await tick();
  assert.equal(q('.question strong').textContent,'问题');
  assert.equal(q('.sender b').textContent,'回复');
  assert.equal(q('.sender .model').textContent,t.model);
  assert.equal(document.title, '审稿');
  q('.request button').onclick();
  const injection = [...document.querySelectorAll('.inspector details')].find(d => d.textContent.includes('桥接注入'));
  assert.ok(injection);
  injection.open = true; injection.ontoggle();
  assert.ok(injection.textContent.includes('调度规则'));
  const call = {id:'t',name:'read_file',status:'running',input:'a.md',atMs:2};
  feed.send('trace', {id:'a',trace:{tools:[call],details:true}});
  q('.actions:not(.request) button').onclick();
  const tool = [...document.querySelectorAll('.inspector details')].find(d => d.textContent.includes('read_file'));
  tool.open = true; tool.ontoggle();
  feed.send('trace',{id:'a',trace:{tools:[{...call,status:'completed',finishedMs:12,output:'OK'}]}});
  assert.ok(tool.open && tool.textContent.includes('OK'));
  assert.ok(injection.open && injection.textContent.includes('调度规则'));
  const answer = '**回答**\n\n<iframe src=x></iframe>';
  feed.send('turn', {...t,status:'completed',answer});
  feed.send('turn', t);
  await tick();
  assert.equal(q('article .body:not(.question) strong').textContent, '回答');
  assert.equal(q('main iframe'),null);
  assert.equal(document.querySelectorAll('article').length,1);
  await q('.sender .copy').onclick();
  assert.equal(clipboard,answer);
  const topic = 'GPT 和 Gemini 测试终端同步';
  const other = {...t,id:'b',root:'b',name:topic,provider:'codex',model:'openai/gpt-6.3-astra'};
  feed.send('turn',other);
  feed.send('focus','b');
  assert.equal(q('.title h1').textContent,topic);
  assert.equal(document.title,topic);
  assert.equal(q('.sender b').textContent,'回复');
  assert.equal(q('.sender .model').textContent, other.model);
  feed.send('turn',{...other,model:'another-model'});
  assert.equal(q('.sender b').textContent,'回复');
  feed.send('turn',{...other,model:'deepseek-chat',provider:'claude'});
  assert.equal(q('.sender .model').textContent,'deepseek-chat');
  feed.send('turn',{...t,id:'c',root:'c',name:undefined,question:'测试消息同步\n补充材料'});
  feed.send('focus','c');
  assert.equal(document.title,'测试消息同步');
  selector.value='a'; selector.onchange();
  assert.equal(q('.title h1').textContent,'审稿');
  assert.ok(injection.open);

  feed.send('turn',{...t,id:'d',root:'d',status:'completed',answer:'done',trace:{lazy:true,count:1,details:true}});
  feed.send('focus','d');
  const files = [...document.querySelectorAll('.actions button')].find(b=>b.textContent==='文件活动');
  assert.deepEqual(requests,[]);
  files.onclick();
  await tick();
  assert.ok(q('article').textContent.includes('sample.md'));
  files.onclick();
  files.onclick();
  await tick();
  assert.deepEqual(requests,[['/inspect/d/d/files','Bearer '+'a'.repeat(32)]]);
});
