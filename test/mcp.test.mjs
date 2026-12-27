import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

test('real MCP stdio discovery, validation, execution and reconnect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-collab-mcp-'));
  // Exercise optional observations without reading the developer's local files.
  await cp(new URL('../dist/', import.meta.url), join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  await mkdir(join(root, 'guidance'));
  for (const provider of ['codex', 'claude']) {
    await writeFile(join(root, 'guidance', provider + '.md'), 'private-fixture-' + provider);
  }
  const fixture = fileURLToPath(new URL('./fixtures/fake-provider.mjs', import.meta.url));
  const modelPolicyPath = await fixturePolicy(root);
  const viewDefaults = join(root, 'view-defaults.json');
  const connect = async (worker = false) => {
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'dist', 'server.js')],
      env: { ...process.env, AI_COLLAB_CHILD: worker ? '1' : '0', AI_COLLAB_STATE_DIR: join(root, 'state'), AI_COLLAB_MODEL_POLICY_FILE: modelPolicyPath,
        AI_COLLAB_VIEW_DEFAULTS_FILE: viewDefaults, AI_COLLAB_CODEX_BIN: fixture, AI_COLLAB_CLAUDE_BIN: fixture, AI_COLLAB_AGY_BIN: fixture },
      stderr: 'pipe',
    }));
    return client;
  };
  let client = await connect();
  try {
    assert.match(client.getInstructions(), /Read-only files and independent review do not imply offline work/);
    const tools = (await client.listTools()).tools;
    const startSchema = tools.find(tool => tool.name === 'start_task').inputSchema;
    assert.ok(startSchema.required.includes('model'));
    assert.match(startSchema.properties.context_mode.description, /agy may still load rules/);
    assert.match(startSchema.properties.web.description, /not all network access/);
    assert.equal(startSchema.properties.env, undefined);
    assert.equal(tools.find(tool => tool.name === 'start_task').inputSchema.properties.effort.enum, undefined);
    for (const name of ['start_task', 'continue_task']) {
      assert.match(JSON.stringify(tools.find(tool => tool.name === name).inputSchema.properties.view), /"native"/);
    }
    const unsupported = await client.callTool({ name: 'start_task', arguments: {
      provider: 'codex', cwd: root, prompt: 'no fallback', model: 'fixture-model', view: 'native',
    } });
    assert.ok(unsupported.isError);
    assert.match(unsupported.content[0].text, /Native view is not integrated/);
    const efforts = { topic: 'efforts', recipient: 'claude', model: 'fixture-model' };
    const query = args => client.callTool({ name: 'get_collaboration_guidance', arguments: args });
    const native = JSON.parse((await query({ topic: 'permissions', recipient: 'antigravity' })).content[0].text);
    assert.deepEqual(native.participants[0].capabilities.native_view, { surface: 'Terminal.app', platforms: ['darwin'] });
    assert.deepEqual(JSON.parse((await query(efforts)).content[0].text), {
      provider: 'claude', model: 'fixture-model', scope: 'cli', source: 'claude --help', effort_levels: ['low', 'medium', 'high', 'new-level'],
    });
    for (const invalid of [{ ...efforts, topic: 'models' }, { topic: 'efforts', model: 'x' },
      { topic: 'efforts', recipient: 'codex' }, { ...efforts, include_model_config: true }]) {
      assert.equal((await query(invalid)).isError, true);
    }
    const targets = await client.callTool({ name: 'get_collaboration_guidance', arguments: { topic: 'targets', recipient: 'codex' } });
    assert.deepEqual(JSON.parse(targets.content[0].text), { enabled: true, targets: [{ provider: 'codex', allowed: ['fixture-model'] }] });
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['cancel_task', 'continue_task', 'control_session', 'get_collaboration_guidance', 'get_task', 'inline_event', 'inline_message', 'show_collaboration', 'start_task']);
    const invalid = await client.callTool({ name: 'start_task', arguments: { provider: 'not-supported' } });
    assert.equal(invalid.isError, true);
    const catalogResponse = await client.callTool({ name: 'get_collaboration_guidance', arguments: {} });
    assert.ok(!catalogResponse.isError);
    const catalog = JSON.parse(catalogResponse.content[0].text);
    assert.deepEqual(catalog.participants.map(participant => participant.provider), ['codex', 'claude', 'antigravity', 'dsh']);
    assert.ok(catalog.participants.every(participant => participant.observations === undefined));
    assert.equal(catalog.model_access_policy.editable_via_mcp, false);
    const operationResponse = await client.callTool({ name: 'get_collaboration_guidance', arguments: { recipient: 'claude', operation: 'compact' } });
    const operation = JSON.parse(operationResponse.content[0].text);
    assert.equal(operation.operations.length, 1);
    assert.equal(operation.operations[0].operation, 'compact');
    assert.ok(operation.operations[0].options.focus);
    assert.equal(operation.participants, undefined);
    const capabilityResponse = await client.callTool({ name: 'get_collaboration_guidance', arguments: { recipient: 'claude', capability: 'shell' } });
    const capability = JSON.parse(capabilityResponse.content[0].text);
    assert.equal(capability.task_capabilities.length, 1);
    assert.equal(capability.task_capabilities[0].implementation, 'integrated');
    assert.equal(capability.participants, undefined);
    assert.equal((await client.callTool({ name: 'get_collaboration_guidance', arguments: { operation: 'compact', capability: 'shell' } })).isError, true);
    const scoped = JSON.parse((await client.callTool({ name: 'get_collaboration_guidance', arguments: { initiator: 'codex', recipient: 'claude', topic: 'observations' } })).content[0].text);
    assert.ok(scoped.participants.every(p => p.observations && !p.capabilities && !p.model_parameters));
    assert.equal(scoped.planning, undefined);
    const delivery = JSON.parse((await client.callTool({ name: 'get_collaboration_guidance', arguments: { topic: 'delivery' } })).content[0].text);
    assert.equal(delivery.delivery.mode, 'pending_tool_response');
    assert.equal(delivery.delivery.unsolicited_model_wakeup, false);
    assert.deepEqual(delivery.delivery.default_views, { codex: false, claude: false, antigravity: false, dsh: false });
    for (const invalid of ['{', '{"providers":{"antigravity":"true"}}', '{"providers":{"unknown":true}}']) {
      await writeFile(viewDefaults, invalid);
      const bad = await client.callTool({ name: 'start_task', arguments: {
        provider: 'claude', cwd: root, prompt: 'invalid default must not dispatch', model: 'fixture-model',
      } });
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, /Cannot read view defaults/);
    }
    // Explicit false bypasses a broken file as well as a configured true.
    const override = await client.callTool({ name: 'start_task', _meta: {model:'ignored-model'}, arguments: {
      initiator_model: 'Manual label',
      provider: 'claude', cwd: root, model: 'fixture-model', prompt: 'override', view: false, wait_until_done: true,
    } });
    assert.equal(JSON.parse(override.content[0].text).result, 'fixture:override');
    const attach = (id, label, _meta) => client.callTool({ name:'show_collaboration',
      arguments:{task_id:id,initiator_model:label}, _meta }).then(r=>r._meta.card.initiator);
    assert.equal(await attach(JSON.parse(override.content[0].text).task_id), 'Manual label');
    await writeFile(viewDefaults, '{}');
    assert.equal((await client.callTool({ name: 'get_collaboration_guidance', arguments: { topic: 'models', capability: 'shell' } })).isError, true);
    for (const arguments_ of [{ sections: ['s1'] }, { include_result: true }, { wait_seconds: 1 }, { wait_until_done: true }]) {
      assert.equal((await client.callTool({ name: 'get_task', arguments: arguments_ })).isError, true);
    }
    const conflict = await client.callTool({ name: 'start_task', arguments: { provider: 'claude', cwd: root, prompt: 'never start conflicting waits', model: 'fixture-model', inherit_model_config: false, wait_seconds: 1, wait_until_done: true } });
    assert.equal(conflict.isError, true);
    const launchId = randomUUID();
    const waitedRaw = await client.callTool({ name: 'start_task', _meta: {'ai-collab/initiator_model':'alpha-7'}, arguments: { request_id: launchId, provider: 'claude', cwd: root, prompt: 'waited answer', model: 'fixture-model', effort: 'new-level', inherit_model_config: false, wait_until_done: true } });
    const waited = JSON.parse(waitedRaw.content[0].text);
    assert.equal(waited.task_id, launchId);
    assert.equal(await attach(launchId,undefined,{model:'other-chat'}),'alpha-7');
    assert.equal(await attach(launchId,'Override'),'Override');
    assert.equal(await attach(launchId),'alpha-7');
    assert.equal(waited.route, undefined);
    const wrong = { task_id: launchId, conversation_id: randomUUID() };
    for (const [name, args] of [
      ['get_task', { ...wrong, details: true, view: 'conversation' }],
      ['get_task', { conversation_id: launchId }], ['cancel_task', wrong],
      ['start_task', { provider: 'claude', model: 'fixture-model', cwd: root, prompt: 'no', request_id: 'bad' }],
      ['control_session', { ...wrong, operation: 'compact' }],
      ['continue_task', { ...wrong, prompt: 'no' }],
      ['continue_task', { task_id: launchId, prompt: 'no', source: 'user' }],
      ['start_task', { provider: 'claude', model: 'fixture-model', cwd: root, prompt: 'no', sender: 'user' }],
    ]) {
      const denied = await client.callTool({ name, arguments: args });
      assert.equal(denied.isError, true, name);
      assert.doesNotMatch(denied.content[0].text, /fixture:waited answer|view_url/);
    }
    assert.equal(waited.status, 'completed');
    assert.equal(waited.result, 'fixture:waited answer');
    assert.equal((await client.callTool({ name: 'get_task', arguments: { task_id: waited.task_id, sections: ['s1'], include_result: false } })).isError, true);
    assert.equal((await client.callTool({ name: 'get_task', arguments: { task_id: waited.task_id, wait_seconds: 46 } })).isError, true);
    const statusOnly = JSON.parse((await client.callTool({ name: 'get_task', arguments: { task_id: waited.task_id, wait_seconds: 45, include_result: false } })).content[0].text);
    assert.equal(statusOnly.result, undefined);
    const nextWaited = JSON.parse((await client.callTool({ name: 'continue_task', arguments: { task_id: waited.task_id, conversation_id: launchId, prompt: 'waited follow-up', effort: 'high', wait_until_done: true } })).content[0].text);
    assert.equal(nextWaited.result, 'fixture:waited follow-up');
    const metadata = async args => {
      const result = await client.callTool({ name: 'get_task', arguments: args });
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    assert.deepEqual(await metadata({ status:'active', count_only:true }), { count:0 });
    assert.deepEqual(await metadata({ task_id:launchId, fields:['status'] }), { status:'completed' });
    const recent = await metadata({ provider:'claude', model:'FIXTURE', status:'completed', fields:['task_id'], limit:1 });
    assert.deepEqual(recent.tasks, [{task_id:nextWaited.task_id}]);
    assert.ok(recent.next_cursor > 0);
    assert.deepEqual((await metadata({ cursor:recent.next_cursor, fields:['task_id'] })).tasks,
      [{ task_id:JSON.parse(override.content[0].text).task_id }]);
    for (const args of [{fields:['prompt']}, {fields:['status'], ...wrong}, {fields:['task_id'], wait_until_done:true},
      {fields:['task_id'], include_result:true}, {count_only:true,fields:['status']}, {limit:21}]) {
      assert.equal((await client.callTool({name:'get_task',arguments:args})).isError,true);
    }
    const continuedDetails = await client.callTool({ name: 'get_task', arguments: { task_id: nextWaited.task_id, details: true, conversation_id: launchId } });
    const route = JSON.parse(continuedDetails.content[0].text).route;
    assert.equal(route.conversation_id, launchId);
    assert.equal(route.sender, 'initiator');
    assert.equal(route.reply.in_reply_to, nextWaited.task_id);
    assert.equal(JSON.parse(continuedDetails.content[0].text).model_parameters.effort, 'high');
    const compactWaited = JSON.parse((await client.callTool({ name: 'control_session', arguments: { task_id: nextWaited.task_id, operation: 'compact', wait_until_done: true } })).content[0].text);
    assert.equal(compactWaited.status, 'completed');
    const pending = JSON.parse((await client.callTool({ name: 'start_task', arguments: { provider: 'claude', cwd: root, prompt: 'HANG_FIXTURE', model: 'fixture-model', inherit_model_config: false, wait_seconds: 1 } })).content[0].text);
    assert.ok(['starting', 'running'].includes(pending.status));
    assert.ok(pending.task_id);
    const immediate = await client.callTool({ name: 'get_task', arguments: { task_id: pending.task_id, wait_seconds: 0 } }, undefined, { timeout: 2000 });
    assert.ok(['running', 'starting'].includes(JSON.parse(immediate.content[0].text).status));
    assert.equal((await client.callTool({ name: 'cancel_task', arguments: { task_id: pending.task_id, extra: true } })).isError, true);
    const child = await connect(true);
    try {
      for (const [name, args] of [['get_task', {}], ['get_task', { task_id: waited.task_id }],
        ['get_collaboration_guidance', { topic: 'targets' }], ['get_collaboration_guidance', { capability: 'shell' }],
        ['get_collaboration_guidance', efforts],
        ['get_collaboration_guidance', { topic: 'delivery' }], ['get_collaboration_guidance', { operation: 'compact' }]]) {
        const denied = await child.callTool({ name, arguments: args });
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /worker sessions/);
      }
    } finally { await child.close(); }
    const awaitingCancellation = client.callTool({ name: 'get_task', arguments: { task_id: pending.task_id } });
    await client.callTool({ name: 'cancel_task', arguments: { task_id: pending.task_id } });
    assert.equal(JSON.parse((await awaitingCancellation).content[0].text).status, 'cancelled');
    const blocked = await client.callTool({ name: 'start_task', arguments: {
      provider: 'claude', model: 'fixture-model', cwd: root, prompt: 'a native boundary must be verified', require_verified_read_boundary: true,
    } });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /verified native file-read boundary/);
    const response = await client.callTool({ name: 'start_task', arguments: {
      provider: 'claude', cwd: root, prompt: 'DELAY_FIXTURE surviving disconnect', model: 'fixture-model', inherit_model_config: false,
    } });
    assert.ok(!response.isError);
    const task = JSON.parse(response.content[0].text);
    assert.deepEqual(Object.keys(task).sort(), ['status', 'task_id']);
    const interruptedWait = client.callTool({ name: 'get_task', arguments: { task_id: task.task_id, wait_until_done: true } }).catch(() => undefined);
    await client.close();
    await interruptedWait;
    client = await connect();
    const result = await client.callTool({ name: 'get_task', arguments: { task_id: task.task_id, wait_until_done: true } });
    const completed = JSON.parse(result.content[0].text);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result, 'fixture:DELAY_FIXTURE surviving disconnect');
    assert.deepEqual(Object.keys(completed).sort(), ['result', 'status', 'task_id']);
    const detailsResponse = await client.callTool({ name: 'get_task', arguments: { task_id: task.task_id, details: true, include_result: false } });
    const details = JSON.parse(detailsResponse.content[0].text);
    assert.equal(details.provider, 'claude');
    assert.ok(details.model_parameters);
    assert.ok(details.timing);
    assert.ok(details.usage_reports);
    assert.ok(!Object.hasOwn(details, 'result'));
    assert.ok(JSON.stringify(completed).length < JSON.stringify(details).length / 3);
    const listResponse = await client.callTool({ name: 'get_task', arguments: {} });
    const listed = JSON.parse(listResponse.content[0].text).tasks;
    assert.deepEqual(Object.keys(listed[0]).sort(), ['provider', 'status', 'task_id']);
    const cancelled = await client.callTool({ name: 'cancel_task', arguments: { task_id: task.task_id } });
    assert.deepEqual(Object.keys(JSON.parse(cancelled.content[0].text)).sort(), ['cancellation_requested', 'status', 'task_id']);
    const guidanceResponse = await client.callTool({ name: 'get_collaboration_guidance', arguments: { initiator: 'codex', recipient: 'claude' } });
    assert.ok(!guidanceResponse.isError);
    const guidance = JSON.parse(guidanceResponse.content[0].text);
    assert.equal(guidance.audience, 'initiator');
    assert.deepEqual(guidance.participants.map(p => p.observations), ['private-fixture-codex', 'private-fixture-claude']);
    for (const provider of ['codex', 'claude']) {
      const echoedTask = await client.callTool({ name: 'start_task', arguments: {
        provider, cwd: root, prompt: 'ECHO_INPUT_FIXTURE return the actual recipient input', model: 'fixture-model', inherit_model_config: false,
        context: 'only the evidence selected for this task',
      } });
      assert.ok(!echoedTask.isError);
      const id = JSON.parse(echoedTask.content[0].text).task_id;
      const echoResponse = await client.callTool({ name: 'get_task', arguments: { task_id: id, wait_seconds: 10 } });
      const echo = JSON.parse(echoResponse.content[0].text);
      assert.equal(echo.status, 'completed');
      assert.ok(echo.result.includes('only the evidence selected for this task'));
      assert.ok(!echo.result.includes('private-fixture-'));
      assert.ok(!echo.result.includes('使用观察'));
      assert.ok(!echo.result.includes('COLLABORATION GUIDANCE'));
      assert.ok(!echo.result.includes('configured_not_tested'));
      assert.ok(!echo.result.includes('file_read_boundary'));
    }
    for (const prompt of ['LONG_FIXTURE', 'FAIL_FIXTURE']) {
      const created = await client.callTool({ name: 'start_task', arguments: { provider: 'claude', cwd: root, prompt, model: 'fixture-model', inherit_model_config: false } });
      const id = JSON.parse(created.content[0].text).task_id;
      const result = await client.callTool({ name: 'get_task', arguments: { task_id: id, wait_seconds: 10 } });
      const body = JSON.parse(result.content[0].text);
      if (prompt === 'LONG_FIXTURE') {
        assert.equal(body.result, undefined);
        assert.ok(body.result_index.entries.length > 1);
        assert.equal(body.output_total_chars, 30000);
        assert.match(body.result_notice, /Large reply/);
        assert.ok(!Object.hasOwn(body, 'model_parameters'));
        const selected = await client.callTool({ name: 'get_task', arguments: { task_id: id, sections: [body.result_index.entries[0].id] } });
        assert.equal(JSON.parse(selected.content[0].text).result.length, body.result_index.entries[0].end);
        const full = await client.callTool({ name: 'get_task', arguments: { task_id: id, include_result: true } });
        assert.equal(JSON.parse(full.content[0].text).result.length, 30000);
        const remainder = await client.callTool({ name: 'get_task', arguments: { task_id: id, output_offset: 2000, output_limit: 60000 } });
        const lastPage = JSON.parse(remainder.content[0].text);
        assert.equal(lastPage.result.length, 28000);
        assert.equal(lastPage.output_offset, 2000);
        assert.equal(lastPage.next_offset, null);
      } else {
        assert.equal(body.status, 'failed');
        assert.match(body.error, /Synthetic CLI failure/);
        assert.ok(!Object.hasOwn(body, 'result'));
      }
    }
    await writeFile(modelPolicyPath, JSON.stringify({ version: 1, enabled: false, models: {} }));
    const denied = await client.callTool({ name: 'start_task', arguments: {
      provider: 'claude', cwd: root, prompt: 'must not run', model: 'fixture-model', inherit_model_config: false,
    } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /collaboration is disabled/);
    const bypass = await client.callTool({ name: 'start_task', arguments: {
      provider: 'claude', cwd: root, prompt: 'must not run', model: 'fixture-model', enabled: true,
    } });
    assert.equal(bypass.isError, true);
  } finally { await client.close(); await rm(root, { recursive: true, force: true }); }
});
