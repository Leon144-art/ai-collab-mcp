import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [host, locale, ...extra] = process.argv.slice(2);
if (!['codex', 'claude', 'antigravity', 'dsh'].includes(host) || extra.length ||
    (locale !== undefined && !['zh-CN', 'en', 'auto'].includes(locale))) {
  console.error('Usage: node scripts/client-config.mjs codex|claude|antigravity|dsh [zh-CN|en|auto]');
  process.exit(1);
}
const entry = fileURLToPath(new URL('../dist/server.js', import.meta.url));
await access(entry);
const template = host === 'codex' ? 'codex.toml' : host + '-mcp.json';
const source = await readFile(new URL('../examples/' + template, import.meta.url), 'utf8');
// JSON string quoting is also valid for TOML basic strings. A callback keeps
// quotes, backslashes and dollar signs in the actual path literal.
const snippet = source.replace('"node"', () => JSON.stringify(process.execPath))
  .replace('"/absolute/path/to/ai-collab-mcp/dist/server.js"', () => JSON.stringify(entry));

if (!locale) process.stdout.write(snippet);
else if (host === 'codex') process.stdout.write(snippet.trimEnd() + '\n\n[mcp_servers.ai-collab.env]\nAI_COLLAB_LOCALE = "' + locale + '"\n');
else {
  const config = JSON.parse(snippet);
  const server = (config.mcpServers ?? config.servers)['ai-collab'];
  server.env = { ...server.env, AI_COLLAB_LOCALE: locale };
  process.stdout.write(JSON.stringify(config, null, 2) + '\n');
}
