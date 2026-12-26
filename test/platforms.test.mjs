import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlanningGuidance } from '../.test-dist/guidance.js';
import { providerIds, platformDescription } from '../.test-dist/platforms.js';
import { Manager } from '../.test-dist/manager.js';
import { invocation, parseEvent } from '../.test-dist/providers/index.js';

const root = await mkdtemp(join(tmpdir(), 'ai-collab-platforms-'));
after(() => rm(root, { recursive: true, force: true }));

test('capability-only queries read no observations, including when both participants are specified', async () => {
  let reads = 0;
  const guidance = new PlanningGuidance(async () => { reads++; return 'private observation'; });
  const catalog = await guidance.get();
  assert.equal(catalog.catalog_scope, 'registered_adapters_not_live_installation_or_login');
  assert.deepEqual(catalog.participants.map(participant => participant.provider), providerIds);
  assert.ok(catalog.participants.every(participant => participant.observations === undefined));
  assert.equal(catalog.planning, undefined);
  const target = await guidance.get(undefined, 'claude');
  assert.equal(target.participants.length, 1);
  assert.equal(target.participants[0].capabilities.file_read_boundary.enforcement, 'native_tool');
  assert.equal(target.participants[0].capabilities.file_read_boundary.verification, 'configured_not_tested');
  assert.equal(target.participants[0].observations, undefined);
  const preparation = await guidance.get('codex', 'claude', false);
  assert.ok(preparation.planning.length);
  assert.ok(preparation.participants.every(participant => participant.observations === undefined));
  assert.equal(reads, 0);
  await assert.rejects(guidance.get(undefined, 'claude', true), /both|initiator and recipient/);
  assert.equal(reads, 0);
});

test('capabilities distinguish instructions, configured tool boundaries and unimplemented allowlists', () => {
  const codex = platformDescription('codex');
  const claude = platformDescription('claude');
  assert.equal(codex.file_read_boundary.enforcement, 'none');
  assert.equal(codex.file_read_boundary.verification, 'not_integrated');
  assert.equal(claude.file_read_boundary.enforcement, 'native_tool');
  assert.equal(claude.file_read_boundary.verification, 'configured_not_tested');
  for (const provider of providerIds) {
    const description = platformDescription(provider);
    assert.equal(description.prompt_file_requests, 'instruction_only');
    assert.equal(description.per_file_allowlist.verification, 'not_integrated');
    assert.ok(description.last_checked.version);
    const command = invocation({ provider, cwd: root, model: provider === 'dsh' ? 'deepseek-official/deepseek-flash' : undefined, prompt: 'check dispatch', access: 'read-only', contextMode: 'clean' }, { dshBin: 'dsh', codexBin: 'codex', claudeBin: 'claude', antigravityBin: 'agy' });
    assert.ok(command.command);
    assert.doesNotThrow(() => parseEvent(provider, '{}'));
  }
});

for (const provider of providerIds) {
  test(`${provider}: required verified read boundary fails before filesystem work or process creation`, async () => {
    const stateDir = join(root, provider);
    const manager = new Manager({ stateDir, maxConcurrent: 1, codexBin: '/not-a-cli', claudeBin: '/not-a-cli', antigravityBin: '/not-a-cli' });
    await assert.rejects(manager.start({
      provider, model: 'fixture-model', cwd: join(root, 'nonexistent-workspace'), prompt: 'do not read outside the boundary',
      require_verified_read_boundary: true,
    }), /verified native file-read boundary/);
    await assert.rejects(access(stateDir), { code: 'ENOENT' });
    assert.throws(() => invocation({
      provider, cwd: root, prompt: 'a stored task must not bypass the check', access: 'read-only',
      contextMode: 'clean', requireVerifiedReadBoundary: true,
    }, { codexBin: 'codex', claudeBin: 'claude', antigravityBin: 'agy' }), /verified native file-read boundary/);
  });
}

test('unsupported permission fields cannot be silently discarded at start or continuation', async () => {
  const manager = new Manager({ stateDir: join(root, 'strict'), maxConcurrent: 1, codexBin: '/not-a-cli', claudeBin: '/not-a-cli', antigravityBin: '/not-a-cli' });
  await assert.rejects(manager.start({ provider: 'codex', model: 'fixture-model', cwd: root, prompt: 'read selected files', allowed_read_paths: ['one.txt'] }), /Unrecognized key/);
  await assert.rejects(manager.continue({ task_id: 'not-needed', prompt: 'change read access', allowed_read_paths: ['one.txt'] }), /Unrecognized key/);
  await assert.rejects(access(manager.settings.stateDir), { code: 'ENOENT' });
});
