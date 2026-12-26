import manifest from '../package.json' with { type: 'json' };
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Opt-in: this script makes real model calls using each CLI's saved authentication.
const singleUse = process.argv.includes('--single-use');
const providers = process.argv.slice(2).filter(arg => arg !== '--single-use');
if (!providers.length) {
  console.error('Usage: npm run smoke -- [--single-use] <provider> [...]. Set AI_COLLAB_SMOKE_<PROVIDER>_MODEL. Makes two calls per provider, or one with --single-use.');
  process.exit(1);
}
const root = await mkdtemp(join(tmpdir(), 'ai-collab-smoke-'));
const client = new Client({ name: 'ai-collab-smoke', version: manifest.version });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
  env: { ...process.env, AI_COLLAB_STATE_DIR: join(root, 'state'), AI_COLLAB_CONVERSATIONS_DIR: join(root, 'conversations') },
  stderr: 'pipe',
});
await client.connect(transport);
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 210_000 });
  const text = response.content.find(part => part.type === 'text')?.text;
  if (response.isError) throw new Error(text);
  return JSON.parse(text);
}
const finish = task_id => call('get_task', { task_id, wait_until_done: true, details: true });
try {
  const tools = await client.listTools();
  const registered = tools.tools.find(tool => tool.name === 'start_task')?.inputSchema.properties?.provider?.enum ?? [];
  for (const provider of providers) {
    if (!registered.includes(provider)) throw new Error('Unknown provider. Choose: ' + registered.join(', '));
    const key = `AI_COLLAB_SMOKE_${provider.toUpperCase()}_MODEL`;
    if (!process.env[key]?.trim()) throw new Error(`Set ${key} to an explicitly selected model before the smoke test.`);
  }
  console.log(JSON.stringify({ tools: tools.tools.map(tool => tool.name), state: root }));
  for (const provider of providers) {
    const start = await call('start_task', {
      provider, cwd: root, timeout_seconds: 180, view: false,
      model: process.env[`AI_COLLAB_SMOKE_${provider.toUpperCase()}_MODEL`],
      session_policy: singleUse ? 'single-use' : 'resumable',
      prompt: 'This is a transport test. Do not use tools, read files, edit files or delegate. '
        + 'Remember this conversation token: COLLAB_ROUND_ONE. Reply with exactly COLLAB_SMOKE_OK.',
    });
    const first = await finish(start.task_id);
    console.log(JSON.stringify({ provider, phase: 'start', ...first }));
    if (first.status !== 'completed' || !first.result.includes('COLLAB_SMOKE_OK')) throw new Error(`${provider} start failed`);
    if (!first.usage_reports?.length) throw new Error(`${provider} did not report usage`);
    if (singleUse) {
      if (first.can_continue || first.cannot_continue_reason !== 'single_use_session') throw new Error(`${provider} single-use policy failed`);
      const denied = await client.callTool({ name: 'continue_task', arguments: { task_id: first.task_id, prompt: 'Must be rejected before a model call.' } });
      if (!denied.isError) throw new Error(`${provider} allowed continuation of a single-use session`);
      const stored = await call('get_task', { task_id: first.task_id });
      if (stored.result !== first.result) throw new Error(`${provider} single-use result was not retained`);
      continue;
    }
    const followup = await call('continue_task', {
      task_id: first.task_id,
      prompt: 'Without using tools or reading files, return only the conversation token I asked you to remember in the previous turn.',
    });
    const second = await finish(followup.task_id);
    console.log(JSON.stringify({ provider, phase: 'continue', ...second }));
    if (second.status !== 'completed' || !second.result.includes('COLLAB_ROUND_ONE')) throw new Error(`${provider} continuation failed`);
    if (second.session_id !== first.session_id || second.history_mode !== 'resumed') throw new Error(`${provider} history was not resumed`);
  }
} finally { await client.close(); }
