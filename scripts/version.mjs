import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const read = async (root, file) => JSON.parse(await readFile(join(root, file), 'utf8'));

// The plugin host and npm need static manifests. Builds check them without
// rewriting the checkout. Only the explicit sync command updates their copies.
export async function projectManifest(root, sync = false) {
  const [pkg, lock, plugin] = await Promise.all(
    ['package.json', 'package-lock.json', 'plugin.json'].map(file => read(root, file)));
  const { name, version } = pkg;
  const entry = lock.packages?.[''];
  if (!name || !entry || [plugin, lock, entry].some(item => item.name !== name))
    throw Error('Expected matching project names in the package, lockfile and plugin manifests.');
  const number = '(?:0|[1-9][0-9]*)';
  const identifier = '(?:' + number + '|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
  const semver = new RegExp(`^${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);
  if (typeof version !== 'string' || !semver.test(version)) throw Error('Invalid package.json version.');
  const changed = [];
  if (plugin.version !== version) {
    plugin.version = version;
    changed.push(['plugin.json', plugin]);
  }
  if (lock.version !== version || entry.version !== version) {
    lock.version = entry.version = version;
    changed.push(['package-lock.json', lock]);
  }
  if (changed.length && !sync)
    throw Error(`Version mismatch in ${changed.map(([file]) => file).join(', ')}. Run npm run version:sync.`);
  for (const [file, value] of changed)
    await writeFile(join(root, file), JSON.stringify(value, null, 2) + '\n');
  return pkg;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const mode = process.argv[2];
  if (!['--check', '--sync'].includes(mode) || process.argv.length !== 3)
    throw Error('Usage: node scripts/version.mjs --check | --sync');
  const pkg = await projectManifest(dirname(dirname(script)), mode === '--sync');
  console.log(`${pkg.name} ${pkg.version} · manifests aligned`);
}
