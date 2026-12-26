import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Never collect an existing dist, user observations, state, or local config.
export async function packageRuntime(root, staging, output) {
  const { name, version, author, license, engines, scripts } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const manifest = { name, version, author, license, private: true, type: 'module', engines,
    scripts: { start: scripts.start, interact: scripts.interact, records: scripts.records, history: scripts.history } };
  // An existing path (including a symlink) is never an upgrade destination.
  await mkdir(output, { mode: 0o700 });
  for (const dir of ['examples', 'scripts']) await mkdir(join(output, dir));
  for (const file of ['LICENSE', 'NOTICE', 'plugin.json', 'mcp.json', 'mcp_config.json', 'scripts/client-config.mjs', 'scripts/export-records.mjs', 'scripts/history.mjs',
      'examples/codex.toml', 'examples/claude-mcp.json', 'examples/antigravity-mcp.json', 'examples/dsh-mcp.json', 'examples/model-policy.json']) {
    await copyFile(join(root,file),join(output,file));
  }
  // Both guides live at the bundle root, so the repository switchers need new targets.
  for (const [source, file, from, to] of [
    ['portable.md', 'README.md', 'zh-CN/portable.md', 'README.zh-CN.md'],
    ['zh-CN/portable.md', 'README.zh-CN.md', '../portable.md', 'README.md'],
  ]) {
    const guide = await readFile(join(root, 'docs', source), 'utf8');
    await writeFile(join(output, file), guide.replace('](' + from + ')', '](' + to + ')'));
  }
  await writeFile(join(output,'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  // The runnable entry appears only when the package is complete.
  await rename(staging,join(output,'dist'));
}
