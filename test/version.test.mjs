import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { projectManifest } from '../scripts/version.mjs';
import { createAppDriver } from '../.test-dist/providers/codex-app.js';
import { createDriver } from '../.test-dist/providers/session-codex.js';

test('version check is read-only and sync updates only the project entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'collab-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = (file, value) => writeFile(join(root, file), JSON.stringify(value));
  const read = async file => JSON.parse(await readFile(join(root, file), 'utf8'));
  const old = { name: 'fixture', version: '0.4.1' };
  const pkg = { ...old, version: '0.5.0-beta.2' };
  const dep = { version: '9.1.0' };
  await write('package.json', pkg);
  await write('plugin.json', { ...old, description: 'keep' });
  await write('package-lock.json', { ...old, packages: { '': old, 'node_modules/example': dep } });
  await assert.rejects(projectManifest(root), /version:sync/);
  assert.equal((await read('plugin.json')).version, old.version);
  assert.equal((await read('package-lock.json')).version, old.version);
  await projectManifest(root, true);
  assert.deepEqual(await projectManifest(root), pkg);
  assert.deepEqual(await read('plugin.json'), { ...pkg, description: 'keep' });
  assert.deepEqual(await read('package-lock.json'), { ...pkg, packages: { '': pkg, 'node_modules/example': dep } });
  await write('package.json', { ...pkg, version: '0.5' });
  await assert.rejects(projectManifest(root, true), /Invalid/);
  assert.equal((await read('plugin.json')).version, pkg.version);
});

test('Codex turns and compaction identify the same project version', async () => {
  const { version } = await projectManifest(process.cwd());
  const task = { provider: 'codex', prompt: 'fixture', resumeSessionId: 'fixture', cwd: tmpdir(),
    access: 'read-only', sessionPolicy: 'resumable', contextMode: 'native', appServer: true };
  const normal = createAppDriver(task, { input: task.prompt }, tmpdir());
  const compact = createDriver({ ...task, operation: 'compact' }, { codexBin: 'unused' });
  for (const driver of [normal, compact]) {
    const request = JSON.parse(driver.invocation.input);
    assert.equal(request.method, 'initialize');
    assert.equal(request.params.clientInfo.version, version);
  }
});
