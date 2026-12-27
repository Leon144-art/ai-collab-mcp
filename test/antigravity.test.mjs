import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { invocation, parseEvent } from '../.test-dist/providers/index.js';
import { parseAgyModelsOutput } from '../.test-dist/providers/antigravity.js';
import { platformDescription } from '../.test-dist/platforms.js';
import { ModelConfiguration } from '../.test-dist/model-config.js';
import { describeTaskCapability, validateTaskCapabilities } from '../.test-dist/task-capabilities.js';
import { describeSessionControl, validateSessionControl } from '../.test-dist/session-controls.js';
import { Manager } from '../.test-dist/manager.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

const settings = { codexBin: 'codex', claudeBin: 'claude', antigravityBin: 'agy' };
const value = (run, flag) => run.args[run.args.indexOf(flag) + 1];
const parsedSettings = run => JSON.parse(value(run, '--settings'));

test('antigravity invocation pins headless stream-json, no-server, and explicit permission boundaries', () => {
  const ro = invocation({
    provider: 'antigravity', cwd: '/tmp', prompt: 'review code', context: 'selected snippet',
    access: 'read-only', contextMode: 'clean', model: 'gemini-4-hydrogen-low',
  }, settings);
  assert.equal(ro.command, 'agy');
  assert.ok(ro.args.includes('--no-server'));
  assert.equal(value(ro, '--input-format'), 'stream-json');
  assert.equal(value(ro, '--output-format'), 'stream-json');
  assert.ok(ro.args.includes('--disable-slash-commands'));
  assert.ok(!ro.args.includes('--sandbox'));
  assert.equal(value(ro, '--model'), 'gemini-4-hydrogen-low');
  assert.equal(ro.env.AI_COLLAB_CHILD, '1');

  const roSettings = parsedSettings(ro);
  assert.equal(roSettings.agentMode, '');
  assert.equal(roSettings.toolPermission, 'request-review');
  assert.equal(roSettings.enableTerminalSandbox, false);
  assert.equal(roSettings.allowNonWorkspaceAccess, false);
  assert.equal(roSettings.sharedServer, 'off');
  assert.equal(roSettings.disableSlashCommands, true);
  assert.deepEqual(roSettings.permissions.deny.sort(), ['command(*)', 'execute_url(*)', 'mcp(*)', 'read_url(*)', 'write_file(*)']);
  assert.equal(roSettings.permissions.allow, undefined);

  const stdinPayload = JSON.parse(ro.input.trim());
  assert.equal(stdinPayload.event, 'user');
  assert.ok(stdinPayload.message.content.startsWith('review code\n\n'));
  assert.ok(stdinPayload.message.content.includes('selected snippet'));

  const ww = invocation({
    provider: 'antigravity', cwd: '/tmp', prompt: 'edit file',
    access: 'workspace-write', contextMode: 'native', model: 'gemini-4-hydrogen', effort: 'low',
    resumeSessionId: '11111111-1111-4111-8111-111111111111',
  }, settings);
  assert.equal(value(ww, '--model'), 'gemini-4-hydrogen');
  assert.equal(value(ww, '--effort'), 'low');
  assert.equal(value(ww, '--conversation'), '11111111-1111-4111-8111-111111111111');
  const wwSettings = parsedSettings(ww);
  assert.equal(wwSettings.agentMode, 'accept-edits');
  assert.equal(wwSettings.toolPermission, 'request-review');
  assert.ok(!wwSettings.permissions.deny.includes('write_file(*)'));
  assert.ok(wwSettings.permissions.deny.includes('command(*)'));
  assert.ok(wwSettings.permissions.deny.includes('mcp(*)'));
});

test('antigravity shell and web_fetch capabilities enforce sandbox isolation and reject unsafe combinations', () => {
  const roShell = invocation({
    provider: 'antigravity', cwd: '/tmp', prompt: 'run tests',
    access: 'read-only', contextMode: 'clean', capabilities: ['shell'],
  }, settings);
  assert.ok(roShell.args.includes('--sandbox'));
  const roShellSettings = parsedSettings(roShell);
  assert.equal(roShellSettings.enableTerminalSandbox, true);
  assert.equal(roShellSettings.toolPermission, 'proceed-in-sandbox');
  assert.ok(roShellSettings.permissions.deny.includes('write_file(*)'));
  assert.ok(!roShellSettings.permissions.deny.includes('command(*)'));
  assert.ok(roShellSettings.permissions.deny.includes('read_url(*)'));

  const fetchOnly = invocation({
    provider: 'antigravity', cwd: '/tmp', prompt: 'fetch docs',
    access: 'read-only', contextMode: 'clean', capabilities: ['web_fetch'],
  }, settings);
  assert.ok(!fetchOnly.args.includes('--sandbox'));
  const fetchSettings = parsedSettings(fetchOnly);
  assert.deepEqual(fetchSettings.permissions.allow, ['read_url(*)']);
  assert.ok(!fetchSettings.permissions.deny.includes('read_url(*)'));
  assert.ok(fetchSettings.permissions.deny.includes('command(*)'));

  const both = invocation({ provider: 'antigravity', cwd: '/tmp', prompt: 'inspect', access: 'read-only',
    contextMode: 'clean', capabilities: ['shell', 'web_fetch'] }, settings);
  assert.ok(both.args.includes('--sandbox'));
  const combined = parsedSettings(both);
  assert.deepEqual(combined.permissions.allow, ['read_url(*)']);
  assert.ok(combined.permissions.deny.includes('write_file(*)'));
  assert.ok(!combined.permissions.deny.includes('command(*)'));
  assert.ok(!combined.permissions.deny.includes('read_url(*)'));
  assert.throws(() => invocation({ provider: 'antigravity', cwd: '/tmp', prompt: 'x', access: 'read-only', contextMode: 'clean', capabilities: ['web_search'] }, settings), /not integrated/);
  assert.throws(() => validateTaskCapabilities('antigravity', ['shell'], ['example.com']), /requires the Claude shell/);
  assert.equal(describeTaskCapability('antigravity', 'web_search').implementation, 'not_integrated');
  assert.equal(describeTaskCapability('antigravity', 'shell').verification, 'tested');
  assert.equal(describeTaskCapability('antigravity', 'web_fetch').verification, 'configured_not_tested');
});

test('antigravity explicitly rejects unsupported single-use, compact, and conflicting model/effort parameters', async () => {
  assert.equal(platformDescription('antigravity').sessions.single_use, 'not_integrated');
  assert.deepEqual(platformDescription('antigravity').sessions.control_operations, []);
  assert.throws(() => invocation({
    provider: 'antigravity', cwd: '/tmp', prompt: 'one shot', access: 'read-only', contextMode: 'clean', sessionPolicy: 'single-use',
  }, settings), /not integrated/);
  assert.equal(describeSessionControl('antigravity', 'compact').implementation, 'not_integrated');
  assert.throws(() => validateSessionControl('antigravity', 'compact', {}, 'clean'), /not integrated/);

  const config = new ModelConfiguration(async () => '{}', {}, '/fake-home', async () => [],
    async () => '  --effort  Reasoning effort (low|medium|high|xhigh)');
  await assert.rejects(config.resolve('antigravity', { model: 'gemini-4-neon-high', effort: 'low' }), /conflicts with effort=low/);
  assert.equal((await config.resolve('antigravity', { model: 'gemini-4-neon-high', effort: 'high' })).effort, 'high');
  assert.equal((await config.resolve('antigravity', { model: 'gemini-4-neon', effort: 'xhigh' })).effort, 'xhigh');
  await assert.rejects(config.resolve('antigravity', { model: 'gemini-4-neon', effort: 'ultra' }), /Unsupported antigravity effort/);
  await assert.rejects(config.resolve('antigravity', { model: 'gemini-4-neon', verbosity: 'low' }), /does not expose/);
  await assert.rejects(config.resolve('antigravity', { model: 'gemini-4-neon', reasoningSummary: 'concise' }), /does not expose/);
  await assert.rejects(config.resolve('antigravity', { model: 'gemini-4-neon', autoCompactTokens: 200000 }), /does not expose/);
});

test('antigravity stream-json parser handles init, tool progress, interim usage, final result, and errors', () => {
  const init = parseEvent('antigravity', JSON.stringify({
    event: 'init',
    conversation_id: '33333333-3333-4333-8333-333333333333',
    init: { model: 'gemini-4-hydrogen-low', cwd: '/tmp', permission_mode: 'request-review' },
  }));
  assert.deepEqual(init, {
    sessionId: '33333333-3333-4333-8333-333333333333',
    model: 'gemini-4-hydrogen-low',
    progress: 'Session started',
  });

  const toolStep = parseEvent('antigravity', JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: '33333333-3333-4333-8333-333333333333',
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: '/tmp/sample.txt', StartLine: 2, EndLine: 3 }, output: '5 lines, 44 bytes' },
    },
  }));
  assert.equal(toolStep.progress, 'Running: read_file');
  assert.equal(toolStep.result, undefined);

  const delta = parseEvent('antigravity', JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: '33333333-3333-4333-8333-333333333333',
      step_index: 5,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: 'partial text',
      usage: { input_tokens: 2980, output_tokens: 376, thinking_tokens: 138, cache_read_tokens: 14902, total_tokens: 3356 },
    },
  }));
  assert.equal(delta.result, undefined);
  assert.equal(delta.completed, undefined);
  assert.deepEqual(delta.usageReports, [{
    source: 'antigravity.step_update.usage',
    scope: 'last_reported_step',
    report_status: 'interim',
    input_basis: 'excludes_cache',
    input_tokens: 2980,
    output_tokens: 376,
    cache_read_input_tokens: 14902,
    reasoning_output_tokens: 138,
  }]);

  const final = parseEvent('antigravity', JSON.stringify({
    event: 'result',
    result: {
      conversation_id: '33333333-3333-4333-8333-333333333333',
      status: 'SUCCESS',
      response: 'ALPHA42\n',
      num_turns: 2,
      usage: { input_tokens: 22867, output_tokens: 831, thinking_tokens: 377, cache_read_tokens: 30735, total_tokens: 23698 },
    },
  }));
  assert.equal(final.completed, true);
  assert.equal(final.result, 'ALPHA42\n');
  assert.equal(final.sessionId, '33333333-3333-4333-8333-333333333333');
  assert.deepEqual(final.usageReports, [{
    source: 'antigravity.result.usage',
    scope: 'session',
    report_status: 'final',
    input_basis: 'excludes_cache',
    input_tokens: 22867,
    output_tokens: 831,
    cache_read_input_tokens: 30735,
    reasoning_output_tokens: 377,
  }]);

  const errorEvent = parseEvent('antigravity', JSON.stringify({
    event: 'result',
    result: { conversation_id: '', status: 'ERROR', response: '', error: 'invalid model selection' },
  }));
  assert.equal(errorEvent.completed, undefined);
  assert.equal(errorEvent.sessionId, undefined);
  assert.equal(errorEvent.error, 'invalid model selection');

  const canceled = parseEvent('antigravity', JSON.stringify({
    event: 'result',
    result: { conversation_id: 'abc', status: 'CANCELED', response: '' },
  }));
  assert.equal(canceled.completed, undefined);
  assert.match(canceled.error, /CANCELED/);

  assert.deepEqual(parseEvent('antigravity', 'not-json'), {});
  assert.deepEqual(parseEvent('antigravity', 'null'), {});
});

test('antigravity model discovery parses agy models output and maps saved display labels without authorizing models', async () => {
  const parsed = parseAgyModelsOutput(
    'gemini-4-neon-high            Gemini Neon (High)\n'
    + 'gemini-4-neon-low\tGemini Neon (Low)\n'
    + 'gemini-pro-orchestrator-neon  Orchestrator (Neon)\n'
    + 'not valid header\n',
  );
  assert.deepEqual(parsed, [
    { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
    { id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ]);

  let discoveredCalls = 0;
  const config = new ModelConfiguration(
    async () => JSON.stringify({ model: 'Gemini Neon (High)', trustedWorkspaces: ['/secret'] }),
    {},
    '/fake-home',
    async () => { discoveredCalls++; return parsed; },
    async () => '  --effort  Reasoning effort (low|medium|high|xhigh)',
  );
  // resolve() must not spawn `agy models`
  const resolved = await config.resolve('antigravity', { model: 'gemini-4-neon-high' });
  assert.equal(resolved.model, 'gemini-4-neon-high');
  assert.equal(discoveredCalls, 0);

  // describe() discovers slugs, infers base model efforts, and maps the saved label to its slug
  const described = await config.describe('antigravity');
  assert.equal(discoveredCalls, 1);
  assert.equal(described.defaults.model, 'gemini-4-neon-high');
  assert.equal(described.aliases['Gemini Neon (High)'], 'gemini-4-neon-high');
  assert.ok(described.known_models.some(entry => entry.id === 'gemini-4-neon-high'));
  assert.deepEqual(described.known_models.find(entry => entry.id === 'gemini-4-neon')?.efforts?.sort(), ['high', 'low']);
  assert.deepEqual((await config.efforts('antigravity', 'gemini-4-neon-high')).effort_levels, ['high']);
  assert.equal((await config.efforts('antigravity', 'gemini-pro-orchestrator-neon')).scope, 'cli');
  assert.equal(discoveredCalls, 1);
  assert.ok(!JSON.stringify(described).includes('/secret'));
});

const root = await mkdtemp(join(tmpdir(), 'ai-collab-agy-'));
const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
await chmod(fixture, 0o755);
const managers = [];
after(async () => {
  for (const m of managers) for (const task of (await m.get()).tasks) {
    if (['starting', 'running'].includes(task.status)) { await m.cancel(task.task_id); await finish(m, task); }
  }
  await rm(root, { recursive: true, force: true });
});

async function finish(manager, task) {
  for (let i = 0; i < 60; i++) {
    const result = await manager.get(task.task_id, undefined, undefined, 1);
    if (!['starting', 'running'].includes(result.status)) return result;
  }
  throw new Error('Antigravity fixture did not terminate');
}

test('antigravity headless end-to-end lifecycle: start, resume, usage, discovery, errors, cancel, and policy enforcement', async () => {
  const policyPath = await fixturePolicy(root);
  const stateDir = join(root, 'state');
  const config = new ModelConfiguration(
    undefined,
    { AGY_CONFIG_DIR: root, AI_COLLAB_AGY_BIN: fixture },
    root,
  );
  const manager = new Manager({
    stateDir,
    modelPolicyPath: policyPath,
    maxConcurrent: 2,
    codexBin: fixture,
    claudeBin: fixture,
    antigravityBin: fixture,
  }, config);
  managers.push(manager);

  // Dynamic model discovery via fake `agy models` lists unapproved models without authorizing them
  const targets = (await manager.targets('antigravity', true)).targets[0];
  assert.deepEqual(targets.allowed.sort(), ['fixture-model', 'gemini-4-hydrogen-low']);
  assert.ok(targets.local_not_allowed.includes('gemini-4-neon-high'));
  await assert.rejects(manager.start({ provider: 'antigravity', cwd: root, prompt: 'blocked', model: 'gemini-4-neon-high' }), /not explicitly allowed/);

  // Single-use and compact are rejected cleanly before reservation
  await assert.rejects(manager.start({ provider: 'antigravity', cwd: root, prompt: 'one-shot', model: 'fixture-model', session_policy: 'single-use' }), /not integrated/);
  const approval = manager.approvePermissions;
  manager.approvePermissions = async () => { throw Error('online shell needs consent'); };
  await assert.rejects(manager.start({ provider: 'antigravity', cwd: root, prompt: 'both', model: 'fixture-model',
    capabilities: ['shell', 'web_fetch'] }), /online shell needs consent/);
  manager.approvePermissions = approval;

  // Normal start + resume
  const headless = { provider:'antigravity', cwd:root, model:'fixture-model', inherit_model_config:false, approval_mode:'deny' };
  const first = await finish(manager, await manager.start({ ...headless, prompt:'hello agy' }));
  assert.equal(first.status, 'completed');
  assert.equal(first.result, 'fixture:hello agy');
  assert.equal(first.history_mode, 'new');
  assert.equal(first.can_continue, true);
  assert.equal(first.model_parameters.reported_model, 'fixture-model');
  assert.equal(first.usage_reports[0].scope, 'session');
  assert.equal(first.usage_reports[0].input_basis, 'excludes_cache');
  assert.equal(first.usage_reports[0].reasoning_output_tokens, 10);

  await assert.rejects(manager.control({ task_id: first.task_id, operation: 'compact' }), /not integrated/);

  const second = await finish(manager, await manager.continue({ task_id: first.task_id, prompt: 'follow up' }));
  assert.equal(second.status, 'completed');
  assert.equal(second.result, 'fixture:follow up');
  assert.equal(second.history_mode, 'resumed');
  assert.equal(second.session_id, first.session_id);
  assert.equal(second.usage_reports[0].input_tokens, 240);

  // Error result, incomplete turn, and session mismatch fail cleanly
  const errTask = await finish(manager, await manager.start({ ...headless, prompt:'ERROR_RESULT_FIXTURE' }));
  assert.equal(errTask.status, 'failed');
  assert.match(errTask.error, /Synthetic agy error/);
  assert.equal(errTask.can_continue, false);

  const incomplete = await finish(manager, await manager.start({ ...headless, prompt:'INCOMPLETE_TURN_FIXTURE' }));
  assert.equal(incomplete.status, 'failed');
  assert.match(incomplete.error, /without confirming turn completion/);

  const mismatch = await finish(manager, await manager.continue({ task_id: second.task_id, prompt: 'CHANGED_SESSION_FIXTURE' }));
  assert.equal(mismatch.status, 'failed');
  assert.match(mismatch.error, /different session ID/);

  // Cancellation preserves interim step usage and session ID
  const hanging = await manager.start({ ...headless, prompt:'PARTIAL_USAGE_HANG_FIXTURE HANG_FIXTURE' });
  for (let i = 0; i < 30 && !(await manager.get(hanging.task_id)).usage_reports; i++) await delay(100);
  await manager.cancel(hanging.task_id);
  const cancelled = await finish(manager, hanging);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.usage_reports[0].report_status, 'interim');
  assert.equal(cancelled.usage_reports[0].reasoning_output_tokens, 3);
  assert.equal(cancelled.can_continue, true);

  // Disabling policy blocks continuation
  await writeFile(policyPath, '{"version":1,"enabled":false,"models":{}}');
  await assert.rejects(manager.continue({ task_id: cancelled.task_id, prompt: 'blocked' }), /collaboration is disabled/);
});
