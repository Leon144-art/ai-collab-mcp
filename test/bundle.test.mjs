import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { fixturePolicy } from './fixtures/model-policy.mjs';

// A built-in-only MCP client keeps this check runnable after node_modules is removed.
async function connect(entry, env) {
  const child = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'] });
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
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const env = { ...process.env, AI_COLLAB_STATE_DIR: join(root, 'state'), AI_COLLAB_MODEL_POLICY_FILE: policyPath,
    AI_COLLAB_CODEX_BIN: join(project, 'test/fixtures/fake-provider.mjs'), AI_COLLAB_CLAUDE_BIN: join(project, 'test/fixtures/fake-provider.mjs') };
  delete env.NODE_PATH;
  const client = await connect(join(root, 'dist/server.js'), env);
  const tool = (name, args) => client.request('tools/call', { name, arguments: args });
  const call = async (name, args) => {
    const response = await tool(name, args);
    assert.ok(!response.isError, response.content?.[0]?.text);
    return JSON.parse(response.content[0].text);
  };
  try {
    assert.equal((await client.request('tools/list')).tools.length, 6);
    const guidance = await call('get_collaboration_guidance', { initiator: 'codex', recipient: 'claude' });
    assert.ok(guidance.participants.every(participant => participant.observations === undefined));
    for (const provider of ['codex', 'claude']) {
      const first = await call('start_task', { provider, model: 'fixture-model', inherit_model_config: false, cwd: root, prompt: 'bundled first', context_mode: provider === 'codex' ? 'native' : 'clean' });
      const completed = await call('get_task', { task_id: first.task_id, wait_seconds: 10 });
      assert.equal(completed.status, 'completed');
      assert.deepEqual(Object.keys(first).sort(), ['status', 'task_id']);
      assert.deepEqual(Object.keys(completed).sort(), ['result', 'status', 'task_id']);
      const firstDetails = await call('get_task', { task_id: first.task_id, details: true, include_result: false });
      const readable = await readFile(firstDetails.record_path, 'utf8');
      assert.ok(readable.includes('bundled first'));
      assert.ok(readable.includes('fixture:bundled first'));
      const next = await call('continue_task', { task_id: first.task_id, prompt: 'bundled second' });
      const second = await call('get_task', { task_id: next.task_id, wait_seconds: 10 });
      assert.equal(second.status, 'completed');
      assert.equal(second.result, 'fixture:bundled second');
      const secondDetails = await call('get_task', { task_id: next.task_id, details: true, include_result: false });
      assert.ok(firstDetails.session_id);
      assert.equal(secondDetails.session_id, firstDetails.session_id);
      const control = await call('control_session', { task_id: next.task_id, operation: 'compact' });
      const compacted = await call('get_task', { task_id: control.task_id, wait_seconds: 10 });
      assert.equal(compacted.status, 'completed', compacted.error);
      assert.equal(compacted.result, 'Native session compaction completed.');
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
