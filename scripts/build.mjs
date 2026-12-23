import { build } from 'esbuild';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const staging = await mkdtemp(join(root, '.bundle-'));
const previous = `${staging}.previous`;
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
let oldOutput = false;
try {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/server.ts', 'src/worker.ts', 'src/records.ts'],
    outdir: staging,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minify: true,
    metafile: true,
    legalComments: 'linked',
    // Bundled CommonJS libraries still need Node's require for built-in modules.
    banner: { js: "import { createRequire as __bundleCreateRequire } from 'node:module';const require = __bundleCreateRequire(import.meta.url);" },
    logLevel: 'warning',
  });
  for (const entry of Object.values(result.metafile.outputs)) {
    for (const imported of entry.imports) {
      if (imported.external && !builtins.has(imported.path)) throw new Error(`Unbundled runtime dependency: ${imported.path}`);
    }
  }

  const packageRoots = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    const offset = input.lastIndexOf('node_modules/');
    if (offset < 0) continue;
    const parts = input.slice(offset + 'node_modules/'.length).split('/');
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
    packageRoots.add(resolve(root, input.slice(0, offset), 'node_modules', name));
  }
  const notices = [];
  for (const directory of [...packageRoots].sort()) {
    const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    const licenses = (await readdir(directory)).filter(name => /^(licen[cs]e|copying)(\..*)?$/i.test(name));
    if (!licenses.length) throw new Error(`Missing third-party license: ${metadata.name}`);
    const contents = await Promise.all(licenses.map(name => readFile(join(directory, name), 'utf8')));
    notices.push(`${metadata.name}@${metadata.version}\n${contents.join('\n')}`);
  }
  await writeFile(join(staging, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n--------------------\n\n'));
  // Publish only after both entry points and notices have been generated successfully.
  try { await rename(output, previous); oldOutput = true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { await rename(staging, output); }
  catch (error) { if (oldOutput) { await rename(previous, output); oldOutput = false; } throw error; }
  console.log(`Bundled server and worker with ${packageRoots.size} dependency notices; runtime needs Node.js only.`);
} finally {
  await rm(staging, { recursive: true, force: true });
  if (oldOutput) await rm(previous, { recursive: true, force: true });
}
