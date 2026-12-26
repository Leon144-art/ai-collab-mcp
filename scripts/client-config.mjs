import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const host = process.argv[2];
if (!['codex', 'claude', 'antigravity', 'dsh'].includes(host)) {
  console.error('Usage: node scripts/client-config.mjs codex|claude|antigravity|dsh');
  process.exit(1);
}
const entry = fileURLToPath(new URL('../dist/server.js', import.meta.url));
await access(entry);
const template = host === 'codex' ? 'codex.toml' : host + '-mcp.json';
const source = await readFile(new URL('../examples/' + template, import.meta.url), 'utf8');
// JSON string quoting is also valid for TOML basic strings. A callback keeps
// quotes, backslashes and dollar signs in the actual path literal.
process.stdout.write(source.replace('"node"', () => JSON.stringify(process.execPath))
  .replace('"/absolute/path/to/ai-collab-mcp/dist/server.js"', () => JSON.stringify(entry)));
