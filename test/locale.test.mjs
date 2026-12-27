import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { runInNewContext, Script } from 'node:vm';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseHTML } from 'linkedom/worker';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parse } from 'smol-toml';
import { resolveLocale } from '../.test-dist/locale.js';
import manifest from '../package.json' with { type: 'json' };
import { localize } from '../scripts/ui-templates.mjs';

test('manual selection wins over client, system and unsupported tags', () => {
  assert.equal(resolveLocale({ LANG: 'en_US.UTF-8' }), 'en');
  assert.equal(resolveLocale({ LANG: 'en_US.UTF-8' }, 'zh-Hant-TW'), 'zh-CN');
  assert.equal(resolveLocale({ LANG: 'zh_TW' }, 'en-GB'), 'en');
  assert.equal(resolveLocale({ LANG: 'en_US' }, 'fr'), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'zh-CN' }, 'en'), 'zh-CN');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'en' }, 'zh-CN'), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'EN-GB', LC_ALL: 'zh_CN' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LANG: 'en_US.UTF-8' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LC_MESSAGES: 'en', LANG: 'zh_CN' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LC_ALL: 'zh_CN', LC_MESSAGES: 'en' }), 'zh-CN');
  for (const tag of ['zh-Hans', 'C', 'fr', 'en/../../file', '']) assert.equal(resolveLocale({ LANG: tag || 'C' }), 'zh-CN');
});

test('client config emits a per-server language without changing its launch path', () => {
  for (const host of ['codex', 'claude', 'antigravity', 'dsh']) {
    const text = execFileSync(process.execPath, ['scripts/client-config.mjs', host, 'en'], { encoding: 'utf8' });
    const config = host === 'codex' ? parse(text).mcp_servers : JSON.parse(text);
    const server = (config.mcpServers ?? config.servers ?? config)['ai-collab'];
    assert.equal(server.env.AI_COLLAB_LOCALE, 'en');
    assert.equal(server.command, process.execPath);
    assert.equal(server.args.length, 1);
  }
});

test('localized templates resolve before user input and retain valid JavaScript', async () => {
  assert.throws(() => localize('const x = ui("only one")'), /two UI string/);
  for (const suffix of ['', '.en']) {
    for (const view of ['card', 'replay', 'pane', 'viewer', 'composer', 'session-panel']) {
      const source = await readFile(new URL('../dist/' + view + suffix + '.html', import.meta.url), 'utf8');
      assert.doesNotMatch(source, /\{\{[^{}|]+\|[^{}|]+\}\}|\bui\(/);
      if (suffix) assert.doesNotMatch(source, /\p{Script=Han}/u);
      if (view === 'viewer' || view === 'card' || view === 'replay' || view === 'pane') assert.ok(source.includes('<html lang="' + (suffix ? 'en' : 'zh-CN') + '">'));
      const script = source.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(script);
      new Script(script[1]);
    }
  }
});

async function connect(t, env, meta) {
  const dir = await mkdtemp(join(tmpdir(), 'collab-locale-'));
  const client = new Client({ name: 'codex-mcp-client', version: '1' });
  t.after(async () => { await client.close(); await rm(dir, { recursive: true, force: true }); });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('dist/server.js')],
    env: { AI_COLLAB_STATE_DIR: dir, AI_COLLAB_HISTORY_SCOPE: 'fixture', ...env } });
  const send = transport.send.bind(transport);
  transport.send = message => {
    if (message.method === 'initialize' && meta) message.params._meta = meta;
    return send(message);
  };
  await client.connect(transport);
  assert.equal(client.getServerVersion().version, manifest.version);
  const { tools } = await client.listTools();
  const tool = name => tools.find(item => item.name === name);
  const page = async name => (await client.readResource({ uri: tool(name)._meta.ui.resourceUri })).contents[0].text;
  const list = async locale => {
    const reply = await client.callTool({ name: 'replay_event', arguments: { action: 'list' }, _meta: { locale } });
    return reply._meta.replay.notice;
  };
  return { client, tool, page, list };
}

test('stdio locale applies before discovery, isolated calls do not change it and manual wins', async t => {
  const { client, tool, page, list } = await connect(t, { LC_ALL: 'zh_CN' }, { 'openai/locale': 'en-GB' });
  assert.equal(tool('start_task').title, 'Start collaboration');
  assert.equal(tool('show_collaboration').title, 'Collaboration');
  assert.equal(tool('replay_collaboration').title, 'Collaboration history');
  assert.match(await page('show_collaboration'), /<html lang="en">/);
  const [en, zh] = await Promise.all([list('en'), list('zh-Hans')]);
  assert.match(en, /No index/);
  assert.match(zh, /暂无/);
  const guidance = async meta => {
    const res = await client.callTool({ name: 'get_collaboration_guidance', arguments: { topic: 'permissions', recipient: 'codex' }, _meta: meta });
    return JSON.parse(res.content[0].text).participants[0].capabilities.file_read_boundary.note;
  };
  assert.match(await guidance({ 'webplus/i18n': 'zh-TW' }), /写入/);
  assert.match(await guidance(), /^Read-only mode restricts writes/);
  const manual = await connect(t, { LC_ALL: 'en_US', AI_COLLAB_LOCALE: 'zh-CN' }, { 'openai/locale': 'en' });
  assert.equal(manual.tool('start_task').title, '发起协作');
  assert.match(await manual.list('en'), /暂无/);
  assert.doesNotMatch(await manual.page('replay_collaboration'), /Conversation list/);
  const english = await connect(t, { AI_COLLAB_LOCALE:'en' });
  for (const host of [manual, english]) {
    for (const name of ['replay_collaboration','show_collaboration']) {
      const html = await host.page(name);
      assert.equal(html.includes('approval_mode'),name==='show_collaboration');
      assert.equal(html.includes('save_defaults'),name==='replay_collaboration');
    }
  }
});

test('auto cards and history use the existing handshake before binding data, with no extra calls', async t => {
  const { page } = await connect(t, { LC_ALL: 'zh_CN', AI_COLLAB_LOCALE: 'auto' });
  for (const replay of [false, true]) {
    const html = await page(replay ? 'replay_collaboration' : 'show_collaboration');
    assert.equal(html.includes('approval_mode'),!replay);
    assert.equal(html.includes('save_defaults'),replay);
    for (const [host, sdk, lang] of [['en-US', 'zh-CN', 'en'], ['zh-Hant', 'en', 'zh-CN'], [undefined, 'en', 'en'], ['fr', undefined, 'zh-CN']]) {
      const { document } = parseHTML(html);
      // linkedom's select.value has no native setter.
      for (const select of document.querySelectorAll('select')) {
        Object.defineProperty(select, 'value', { writable: true, value: select.options[0].value });
      }
      const sent = [];
      const parent = { postMessage(message) { sent.push(message); } };
      let receive;
      runInNewContext(document.querySelector('script').textContent, {
        document, parent, openai: { locale: sdk }, addEventListener(type, fn) { if (type === 'message') receive = fn; },
        setTimeout() {}, clearTimeout() {}, matchMedia: () => ({ matches: true, addEventListener() {} }),
      });
      const deliver = data => receive({ source: parent, data: { jsonrpc: '2.0', ...data } });
      assert.equal(sent[0].method, 'ui/initialize');
      assert.equal(sent[0].params.appInfo.version, manifest.version);
      const binding = { method: 'ui/notifications/tool-result', params: { _meta: { card: { key: 'fixture', task: 'turn' } } } };
      const early = host === 'en-US';
      if (early) deliver(binding);
      assert.equal(sent.length, 1);
      deliver({ id: sent[0].id, result: { hostCapabilities: {}, hostContext: { locale: host } } });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(document.documentElement.lang, lang);
      const english = lang === 'en';
      assert.equal(document.querySelector('textarea').getAttribute('aria-label'), english ? 'Interjection' : '插话内容');
      assert.equal(document.querySelector('#send-now').textContent, english ? 'Send now' : '立即发送');
      assert.equal(document.querySelector('#swatches [aria-pressed=true]').textContent, english ? 'Follow client' : '跟随客户端');
      assert.equal(document.querySelector('#swatches [value=auto]').textContent, english ? 'Grayscale' : '明暗灰阶');
      assert.equal(document.querySelector('#appearance-title').textContent, english ? 'Appearance' : '外观');
      assert.equal(document.querySelector('#reading-title').textContent, english ? 'Reading' : '阅读');
      assert.equal(document.querySelector('#reduce-motion option').textContent, english ? 'Follow system' : '跟随系统');
      assert.equal(sent[1]?.method, 'ui/notifications/initialized', document.querySelector('#note').textContent);
      if (replay) {
        assert.equal(document.querySelector('#library h1').textContent, english ? 'Collaboration history' : '协作回看');
        assert.equal(document.querySelector('#history-cancel').textContent, english ? 'Cancel' : '取消');
        assert.equal(document.querySelector('#history-menu').getAttribute('aria-label'), english ? 'Conversation actions' : '会话操作');
        assert.equal(sent[2].params.arguments.action, 'list');
      } else {
        if (!early) {
          assert.equal(sent.length, 2);
          deliver(binding);
        }
        assert.equal(sent[2].params.arguments.action, 'sync');
      }
      assert.equal(sent[2].params._meta.locale, lang);
      assert.equal(sent[2].method, 'tools/call');
      assert.equal(sent[2].params.name, replay ? 'replay_event' : 'inline_event');
      assert.equal(sent.length, 3);
    }
  }
});
