import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { parse } from 'smol-toml';
import { resolveLocale } from '../.test-dist/locale.js';
import { localize } from '../scripts/ui-templates.mjs';

test('locale selection stays explicit, handles regional tags and honors LC precedence', () => {
  assert.equal(resolveLocale({ LANG: 'en_US.UTF-8' }), 'zh-CN');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'EN-GB', LC_ALL: 'zh_CN' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LANG: 'en_US.UTF-8' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LC_MESSAGES: 'en', LANG: 'zh_CN' }), 'en');
  assert.equal(resolveLocale({ AI_COLLAB_LOCALE: 'auto', LC_ALL: 'zh_CN', LC_MESSAGES: 'en' }), 'zh-CN');
  for (const tag of ['zh-Hans', 'C', 'fr', 'en/../../file', '']) assert.equal(resolveLocale({ AI_COLLAB_LOCALE: tag }), 'zh-CN');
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
    for (const view of ['card', 'viewer', 'composer', 'session-panel']) {
      const source = await readFile(new URL('../dist/' + view + suffix + '.html', import.meta.url), 'utf8');
      assert.doesNotMatch(source, /\{\{[^{}|]+\|[^{}|]+\}\}|\bui\(/);
      if (suffix) assert.doesNotMatch(source, /\p{Script=Han}/u);
      if (view === 'viewer' || view === 'card') assert.ok(source.includes('<html lang="' + (suffix ? 'en' : 'zh-CN') + '">'));
      const script = source.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(script);
      new Script(script[1]);
    }
  }
});
