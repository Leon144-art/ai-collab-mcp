import { spawnSync } from 'node:child_process';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dependencies = join(root, 'node_modules');
const staging = await mkdtemp(join(root, '.bundle-prune-'));
const saved = join(staging, 'node_modules');
let moved = false;
let verified = false;
try {
  try { await rename(dependencies, saved); moved = true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const check = spawnSync(process.execPath, ['--test', 'test/bundle.test.mjs'], { cwd: root, stdio: 'inherit', timeout: 60000 });
  if (check.status !== 0) throw new Error('Dependency-free runtime check failed; restoring development dependencies.');
  verified = true;
  await rm(join(root, '.test-dist'), { recursive: true, force: true });
} finally {
  if (moved && !verified) { await rename(saved, dependencies); moved = false; }
  if (verified || !moved) await rm(staging, { recursive: true, force: true });
}
console.log('Removed node_modules and .test-dist. Runtime is ready; restore development tools with npm ci --ignore-scripts.');
