import './fixtures/chinese-ui.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { fixturePolicy } from './fixtures/model-policy.mjs';

// A built-in-only MCP client keeps this check runnable after node_modules is removed.
async function connect(entry, env, preload = []) {
  const child = spawn(process.execPath, [...preload,entry], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let sequence = 0;
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-2000); });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const message = JSON.parse(line);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  child.on('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(`Bundled server closed: ${stderr}`));
    }
    pending.clear();
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) { lines.close(); return; }
    const stopped = once(child, 'close');
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    try { await stopped; } finally { clearTimeout(timer); lines.close(); }
  };
  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bundle-check', version: '1' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return { request, close };
  } catch (error) { await close(); throw error; }
}

test('bundled runtime works outside the project without installed dependencies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-bundle-'));
  const project = fileURLToPath(new URL('../', import.meta.url));
  const policyPath = await fixturePolicy(root);
  await cp(join(project, 'dist'), join(root, 'dist'), { recursive: true });
  await access(join(root, 'dist/providers/antigravity-native.js'));
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const env = { ...process.env, AI_COLLAB_STATE_DIR: join(root, 'state'), AI_COLLAB_MODEL_POLICY_FILE: policyPath,
    AI_COLLAB_VIEW_DEFAULTS_FILE: join(root, 'view-defaults.json'),
    AI_COLLAB_CODEX_BIN: join(project, 'test/fixtures/fake-provider.mjs'), AI_COLLAB_CLAUDE_BIN: join(project, 'test/fixtures/fake-provider.mjs'), AI_COLLAB_AGY_BIN: join(project, 'test/fixtures/fake-provider.mjs') };
  delete env.NODE_PATH;
  // Only this isolated test process simulates a Mac dialog. Production has no bypass flag.
  const dialog = join(root,'fixture-dialog.mjs');
  await writeFile(dialog, `
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import assert from 'node:assert/strict';
    assert.ok(process.env.AI_COLLAB_CODEX_BIN.endsWith('fake-provider.mjs'));
    Object.defineProperty(process, 'platform', {value:'darwin'});
    const spawn = child.spawn;
    child.spawn = (file,args,options) => {
      if (file !== '/usr/bin/osascript') return spawn(file,args,options);
      assert.deepEqual(args,['-l','JavaScript','-']);
      return spawn(process.execPath,['-e',
        "const script=require('node:fs').readFileSync(0,'utf8'); if(script.includes('codex / fixture-model') && script.includes('cancelButton:1')) console.log('accepted')"
      ],options);
    };
    syncBuiltinESMExports();
  `);
  const client = await connect(join(root, 'dist/server.js'), {...env, AI_COLLAB_APPROVAL:'system'}, ['--import', dialog]);
  const tool = (name, args) => client.request('tools/call', { name, arguments: args });
  const call = async (name, args) => {
    const response = await tool(name, args);
    assert.ok(!response.isError, response.content?.[0]?.text);
    return JSON.parse(response.content[0].text);
  };
  try {
    assert.equal((await client.request('tools/list')).tools.length, 9);
    const guidance = await call('get_collaboration_guidance', { initiator: 'codex', recipient: 'claude' });
    assert.ok(guidance.participants.every(participant => participant.observations === undefined));
    for (const provider of ['codex', 'claude', 'antigravity']) {
      const first = await call('start_task', { provider, model: 'fixture-model', inherit_model_config: false, cwd: root, prompt: 'bundled first', context_mode: provider === 'codex' ? 'native' : 'clean' });
      const completed = await call('get_task', { task_id: first.task_id, wait_seconds: 10 });
      assert.equal(completed.status, 'completed');
      assert.deepEqual(Object.keys(first).sort(), ['status', 'task_id']);
      assert.deepEqual(Object.keys(completed).sort(), ['result', 'status', 'task_id']);
      const firstDetails = await call('get_task', { task_id: first.task_id, details: true, include_result: false });
      assert.equal(firstDetails.session_name, undefined);
      assert.equal(firstDetails.approval_mode, 'review');
      if (provider === 'antigravity') assert.equal(firstDetails.transport, 'acp');
      assert.equal(firstDetails.view, undefined);
      const readable = await readFile(firstDetails.record_path, 'utf8');
      assert.ok(readable.includes('bundled first'));
      assert.ok(readable.includes('fixture:bundled first'));
      const next = await call('continue_task', { task_id: first.task_id, prompt: 'bundled second' });
      const second = await call('get_task', { task_id: next.task_id, wait_seconds: 10 });
      assert.equal(second.status, 'completed');
      assert.equal(second.result, 'fixture:bundled second');
      const secondDetails = await call('get_task', { task_id: next.task_id, details: true, include_result: false });
      assert.equal(secondDetails.session_name, undefined);
      assert.equal(secondDetails.approval_mode, 'review');
      assert.equal(secondDetails.view, undefined);
      assert.ok(firstDetails.session_id);
      assert.equal(secondDetails.session_id, firstDetails.session_id);
      if (provider === 'antigravity') {
        const unsupported = await tool('control_session', { task_id: next.task_id, operation: 'compact' });
        assert.equal(unsupported.isError, true);
        assert.match(unsupported.content[0].text, /not integrated/);
      } else {
        const control = await call('control_session', { task_id: next.task_id, operation: 'compact' });
        const compacted = await call('get_task', { task_id: control.task_id, wait_seconds: 10 });
        assert.equal(compacted.status, 'completed', compacted.error);
        assert.equal(compacted.result, 'Native session compaction completed.');
      }
    }
    const largeTask = await call('start_task', { provider: 'claude', model: 'fixture-model', inherit_model_config: false, cwd: root, prompt: 'BIG_BODY_FIXTURE' });
    const indexed = await call('get_task', { task_id: largeTask.task_id, wait_seconds: 10 });
    assert.equal(indexed.result, undefined);
    assert.equal(indexed.output_total_chars, 100000);
    assert.ok(indexed.result_index.entries.length);
    const full = await call('get_task', { task_id: largeTask.task_id, include_result: true });
    assert.equal(full.result.length, 100000);
    const fragment = await call('get_task', { task_id: largeTask.task_id, sections: [indexed.result_index.entries[0].id] });
    assert.equal(fragment.result.length, indexed.result_index.entries[0].end);
    await writeFile(policyPath, '{"version":1,"enabled":false,"models":{}}');
    const blocked = await tool('start_task', { provider: 'claude', model: 'fixture-model', inherit_model_config: false, cwd: root, prompt: 'must not run' });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /collaboration is disabled/);
    assert.ok((await readFile(join(root, 'dist/THIRD_PARTY_NOTICES.txt'), 'utf8')).includes('@modelcontextprotocol/sdk'));
  } finally { await client.close(); await rm(root, { recursive: true, force: true }); }
});

test('one read-only view follows selected CLI conversations across MCP clients', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'collab-view-'));
  const project = fileURLToPath(new URL('../', import.meta.url));
  const entry = join(project, 'dist/server.js');
  const fixture = join(project, 'test/fixtures/fake-provider.mjs');
  const defaults = join(root, 'view-defaults.json');
  const env = { ...process.env, CODEX_HOME: root, AI_COLLAB_STATE_DIR: join(root, 'state'), AI_COLLAB_MODEL_POLICY_FILE: await fixturePolicy(root),
    AI_COLLAB_VIEW_DEFAULTS_FILE: defaults,
    AI_COLLAB_AGY_BIN: fixture, AI_COLLAB_CODEX_BIN: fixture };
  const client = await connect(entry, env), other = await connect(entry, env);
  const call = async (name, args, server = client) => {
    const reply = await server.request('tools/call', { name, arguments: args });
    assert.ok(!reply.isError, reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  };
  const options = { provider: 'antigravity', model: 'fixture-model', cwd: root, inherit_model_config: false };
  const abort = new AbortController();
  try {
    const settings = JSON.stringify({ default: false, providers: { antigravity: true } });
    await writeFile(defaults, settings);
    const hidden = await call('start_task', { ...options, prompt: 'unselected', context: 'do-not-display', view: false, wait_until_done: true });
    assert.deepEqual(Object.keys(hidden).sort(), ['result', 'status', 'task_id']);
    assert.equal(await readFile(defaults, 'utf8'), settings);
    await writeFile(join(root, 'config.toml'), '[desktop]\nsansFontSize=13\ncodeFontSize=11\n[desktop.appearanceLightChromeTheme.fonts]\nui="PingFang SC"\n[ignored]\ntoken="do-not-display"');
    const title = '复核 <img src=x> · 问答';
    const prompt = 'CONTROLLED_EXIT_FIXTURE 中文\n\n实际问题 </script>';
    const first = await call('start_task', { ...options, session_name: title, prompt, context: 'selected evidence' });
    assert.equal(first.view_error, undefined);
    assert.ok(first.view_url);
    const opening = await call('get_task', { task_id: first.task_id, view: true }, other);
    assert.equal(opening.view_pending, true);
    assert.equal(opening.view_url, undefined);
    const { origin, hash } = new URL(first.view_url);
    assert.equal(new URL(origin).hostname, '127.0.0.1');
    const endpoint = origin + '/events/' + hash.slice(1);
    const page = await (await fetch(origin)).text();
    assert.ok(!page.includes(hash.slice(1)) && !page.includes(prompt));
    new Script(page.match(/<script>([\s\S]+)<\/script>/)[1]);
    const markdown = await (await fetch(origin + '/view-markdown.js')).text();
    assert.ok(markdown.includes('renderMessage'));
    for (const part of markdown.matchAll(/\.\/(view-[\w-]+\.js)/g)) {
      assert.equal((await fetch(origin + '/' + part[1])).status, 200);
    }
    assert.equal((await fetch(origin + '/view-style.css')).status, 200);
    assert.equal((await fetch(origin + '/viewer.js')).status, 404);
    assert.equal((await fetch(origin + '/events/missing')).status, 404);
    assert.equal((await fetch(endpoint, { headers: { Origin: 'https://unrelated.invalid' } })).status, 404);
    assert.equal((await fetch(endpoint, { method: 'POST' })).status, 404);
    const subscribe = async (url = endpoint, excluded = []) => {
      const response = await fetch(url, { signal: abort.signal });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^text\/event-stream/);
      const lines = createInterface({ input: Readable.fromWeb(response.body) })[Symbol.asyncIterator]();
      return async predicate => {
        for (;;) {
          const { value: line, done } = await lines.next();
          assert.ok(!done);
          if (!line.startsWith('data: ')) continue;
          assert.ok(!line.includes('do-not-display') && !line.includes(hidden.task_id));
          for (const other of excluded) assert.ok(!line.includes(other), 'foreign event in read scope');
          const value = JSON.parse(line.slice(6));
          if (predicate(value)) return value;
        }
      };
    };
    const next = await subscribe();
    const font = await next(event => !!event.fontSize);
    assert.equal(font.fontSize, 13);
    assert.equal(font.light.ui, 'PingFang SC');
    const pending = await next(event => event.id === first.task_id);
    assert.equal(pending.question, prompt);
    assert.equal(pending.sender, '发起方');
    assert.equal(pending.name, title);
    assert.equal(pending.status, 'running');
    assert.equal(pending.answer, undefined);
    assert.equal(pending.cwd, undefined);
    assert.equal(pending.meta.cwd, await realpath(root));
    assert.equal(pending.meta.modelSnapshot, undefined);
    const inspect = (turn, part, token = hash.slice(1)) => fetch(origin + '/inspect/' + turn.root + '/' + turn.id + '/' + part,
      { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(pending.trace.context, undefined);
    assert.equal((await (await inspect(pending,'request')).json()).context, 'selected evidence');
    await writeFile(join(root, 'config.toml'), '[desktop]\nsansFontSize=15\ncodeFontSize=12\n');
    assert.equal((await next(event => event.fontSize === 15)).codeSize, 12);
    await writeFile(join(root, 'exit-provider'), '');
    const result = await next(event => event.id === first.task_id && event.status === 'completed');
    assert.equal(result.answer, 'fixture:' + prompt);
    assert.equal(result.trace.input, undefined);
    assert.equal(result.trace.tools, undefined);
    assert.equal(result.trace.count, 1);
    const request = await (await inspect(result,'request')).json();
    const tools = (await (await inspect(result,'tools')).json()).tools;
    const files = await (await inspect(result,'files')).json();
    assert.equal(files.entries[0].path, '/tmp/sample.txt');
    assert.equal(files.entries[0].status, 'completed');
    assert.equal(files.entries[0].action, '读取');
    assert.equal(request.env, undefined);
    assert.ok(request.input.startsWith(`【${title}】\n${prompt}\n\nDo the requested task only;`));
    assert.ok(request.input.endsWith('Reference material:\nselected evidence'));
    assert.ok(request.args.includes('--no-server'));
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, 'read_file');
    assert.match(tools[0].input, /sample\.txt/);
    assert.equal(tools[0].output, '5 lines, 40 bytes');
    assert.equal(result.trace.source, 'captured');
    assert.equal(result.meta.usageReports[0].input_tokens, 120);
    assert.equal(result.meta.exitCode, 0);
    assert.equal(result.trace.env, undefined);
    const reused = await call('get_task', { task_id: first.task_id, view: true }, other);
    assert.equal(reused.view_reused, true);
    assert.equal(reused.view_url, undefined);
    assert.equal(reused.result, undefined);
    await writeFile(defaults, JSON.stringify({ default: true, providers: { antigravity: false, codex: false } }));
    const guidance = await call('get_collaboration_guidance', { topic: 'delivery' }, other);
    assert.deepEqual(guidance.delivery.default_views, { codex: false, claude: true, antigravity: false, dsh: true });
    const background = await call('start_task', { ...options, prompt: 'changed default', wait_until_done: true });
    assert.deepEqual(Object.keys(background).sort(), ['result', 'status', 'task_id']);
    // A conversation link must not join the dashboard or learn the IDs of
    // other conversations by way of focus, trace, live events or replay.
    const isolated = async id => {
      const result = await call('get_task', { task_id: id, view: 'conversation' }, other);
      assert.equal(result.result, undefined);
      const link = new URL(result.view_url);
      assert.equal(link.origin, origin);
      assert.notEqual(link.hash, hash);
      return origin + '/events/' + link.hash.slice(1);
    };
    const isolatedEndpoint = await isolated(background.task_id);
    assert.equal((await fetch(isolatedEndpoint, { method: 'POST' })).status, 404);
    const otherKey = isolatedEndpoint.split('/').at(-1);
    for (const part of ['request','files','tools','history']) {
      assert.equal((await inspect(result, part, otherKey)).status,404);
      assert.equal((await inspect(result, part, 'x'.repeat(32))).status,404);
      assert.equal((await inspect({root:background.task_id,id:result.id}, part, otherKey)).status,404);
    }
    const scoped = await subscribe(isolatedEndpoint, [first.task_id, title, 'selected evidence', '又一场协作']);
    assert.equal((await scoped(e => e.id === background.task_id)).answer, background.result);
    const continued = await call('continue_task', { task_id: first.task_id, prompt: 'DELAY_FIXTURE BIG_BODY_FIXTURE' });
    const follow = await next(event => event.id === continued.task_id);
    assert.equal(follow.root, first.task_id);
    assert.equal(follow.name, title);
    assert.equal(follow.status, 'running');
    const followDone = await next(event => event.id === continued.task_id && event.status === 'completed');
    assert.equal(followDone.answer.length, 100000);
    assert.equal((await (await inspect(followDone,'tools')).json()).tools[0].output, '5 lines, 40 bytes');
    const followRequest = await (await inspect(followDone,'request')).json();
    assert.ok(!followRequest.input.includes('selected evidence'));
    assert.ok(!followRequest.input.includes(title));
    // A temporary web override must win over the inline default.
    const priorDefaults = await readFile(defaults, 'utf8');
    await writeFile(defaults, JSON.stringify({providers:{codex:'inline'}}));
    const running = call('start_task', { ...options, provider: 'codex', prompt: '又一场协作 DELAY_FIXTURE', view: true, wait_until_done: true }, other);
    const question = await next(event => event.question === '又一场协作 DELAY_FIXTURE');
    assert.equal(question.status, 'running');
    const parallel = await running;
    assert.equal(parallel.view_hint, undefined);
    await writeFile(defaults, priorDefaults);
    assert.equal(parallel.view_reused, true);
    assert.equal(parallel.view_url, undefined);
    assert.equal((await next(event => event.id === parallel.task_id && event.status === 'completed')).answer, parallel.result);
    const own = await call('continue_task', { task_id: background.task_id, prompt: 'only-this-conversation', view: false, wait_until_done: true });
    assert.equal((await scoped(e => e.id === own.task_id && e.status === 'completed')).answer, own.result);
    const reuse = await call('get_task', { task_id: own.task_id, view: 'conversation' }, other);
    assert.equal(reuse.view_reused, true);
    assert.equal(reuse.view_url, undefined);
    const replayScoped = await subscribe(isolatedEndpoint, [first.task_id, parallel.task_id, continued.task_id, title]);
    assert.equal((await replayScoped(e => e.id === own.task_id)).root, background.task_id);
    await client.close();
    const replay = await subscribe(endpoint, [background.task_id, own.task_id, 'only-this-conversation']);
    assert.equal((await replay(event => event.id === first.task_id)).answer, result.answer);
    assert.equal((await replay(event => event.id === continued.task_id)).answer.length, 100000);
    assert.equal((await replay(event => event.id === parallel.task_id)).question, '又一场协作 DELAY_FIXTURE');
    await replay(event => event === parallel.task_id);
    // Adding an isolated feed to the dashboard is explicit and doesn't widen its link.
    const add = await call('get_task', { task_id: own.task_id, view: true }, other);
    assert.equal(add.view_reused, true);
    assert.equal((await next(e => e.id === own.task_id)).answer, own.result);
    const only = await subscribe(isolatedEndpoint, [first.task_id, parallel.task_id, continued.task_id]);
    assert.equal((await only(e => e.id === own.task_id)).root, background.task_id);
  } finally {
    abort.abort();
    await Promise.all([client.close(), other.close()]);
    await rm(root, { recursive: true, force: true });
  }
});
