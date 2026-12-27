import { projectManifest } from './version.mjs';
import { automaticCard, cardTemplate, compactCard, localize } from './ui-templates.mjs';
import { build } from 'esbuild';
import { copyFile, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const portable = process.argv[2] === '--portable';
if (portable && (!process.argv[3] || process.argv.length !== 4)) throw new Error('Usage: npm run portable -- <new-folder>');
const output = portable ? resolve(process.argv[3]) : join(root, 'dist');
const manifest = await projectManifest(root);
const staging = await mkdtemp(join(dirname(output), '.bundle-'));
const previous = `${staging}.previous`;
const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
let oldOutput = false;
try {
  const nativeDrivers = (await readdir(join(root, 'src/providers')))
    .filter(file => file.endsWith('-native.ts')).map(file => 'src/providers/' + file);
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/server.ts', 'src/worker.ts', 'src/records.ts', 'src/history.ts', 'src/viewer.ts', 'src/interact.ts', ...nativeDrivers],
    outdir: staging,
    bundle: true,
    define: { __PORTABLE__: JSON.stringify(portable), __PROJECT_VERSION__: JSON.stringify(manifest.version) },
    // Keep shared manager/validation code in one local chunk. Entry points,
    // including the opt-in operator, stay independently loadable.
    splitting: true,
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
  const display = await build({
    absWorkingDir: root,
    entryPoints: ['src/view-markdown.mjs', 'src/view-style.css'],
    chunkNames: 'view-[name]-[hash]',
    outdir: staging, platform: 'browser', target: 'es2022', format: 'esm',
    bundle: true, splitting: true, minify: true, metafile: true,
    loader: { '.woff2': 'dataurl' }, legalComments: 'none', logLevel: 'warning',
  });
  // The embedded page has no network access. Share the same display and Markdown helpers safely.
  const format = await build({ absWorkingDir: root, entryPoints: ['src/inline-format.ts'], bundle: true,
    plugins: [{ name: 'browser-locale', setup(ctx) {
      ctx.onResolve({ filter: /^\.\/locale\.js$/ }, () => ({ path: join(root, 'src/browser-locale.mjs') }));
    } }],
    globalName: 'presentation', format: 'iife', platform: 'browser', target: 'es2022', write: false,
    minify: true, metafile: true, legalComments: 'none', charset: 'utf8' });
  const inlineMarkdown = await build({ absWorkingDir: root, entryPoints: ['src/inline-markdown.mjs'], bundle: true,
    globalName: 'inlineMarkdown', format: 'iife', platform: 'browser', target: 'es2022', write: false,
    minify: true, metafile: true, legalComments: 'none', charset: 'utf8' });
  // Keep the engine outside the Markdown initializer. Inline resources
  // cannot fetch a module or font from the local viewer.
  const inlineTex = await build({
    absWorkingDir: root, entryPoints: ['src/temml.mjs', 'src/markdown.css'],
    globalName: 'inlineTex', outdir: staging, format: 'iife', platform: 'browser', target: 'es2022',
    loader: { '.woff2': 'dataurl' }, bundle: true, write: false,
    minify: true, metafile: true, legalComments: 'none', charset: 'utf8',
  });
  const allOutputs = [
    ...Object.values(result.metafile.outputs),
    ...Object.values(display.metafile.outputs),
    ...Object.values(format.metafile.outputs),
    ...Object.values(inlineMarkdown.metafile.outputs),
    ...Object.values(inlineTex.metafile.outputs),
  ];
  for (const entry of allOutputs) {
    for (const imported of entry.imports) {
      // Temml bundles a few math glyphs as inline SVG images, with no network requests.
      if (imported.kind === 'url-token' && imported.path.startsWith('data:image/svg+xml,')) continue;
      if (imported.external && !builtins.has(imported.path)) throw new Error(`Unbundled runtime dependency: ${imported.path}`);
    }
  }
  for (const input of Object.keys(inlineMarkdown.metafile.inputs)) {
    if (/(?:^|\/)(?:temml|highlight\.js|view-highlight\.mjs)(?:\/|$)/.test(input)) {
      throw new Error(`Unexpected heavy dependency in inline card bundle: ${input}`);
    }
  }

  const packageRoots = new Set();
  for (const input of [
    ...Object.keys(result.metafile.inputs),
    ...Object.keys(display.metafile.inputs),
    ...Object.keys(format.metafile.inputs),
    ...Object.keys(inlineMarkdown.metafile.inputs),
    ...Object.keys(inlineTex.metafile.inputs),
  ]) {
    const offset = input.lastIndexOf('node_modules/');
    if (offset < 0) continue;
    const parts = input.slice(offset + 'node_modules/'.length).split('/');
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
    packageRoots.add(resolve(root, input.slice(0, offset), 'node_modules', name));
  }
  const notices = [];
  for (const directory of [...packageRoots].sort()) {
    const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    const licenses = (await readdir(directory)).filter(name => /^(licen[cs]e|copying)([.-].*)?$/i.test(name));
    if (!licenses.length) throw new Error(`Missing third-party license: ${metadata.name}`);
    const contents = await Promise.all(licenses.map(name => readFile(join(directory, name), 'utf8')));
    notices.push(`${metadata.name}@${metadata.version}\n${contents.join('\n')}`);
  }
  notices.push(await readFile(join(root, 'src/fonts/NOTICE.txt'), 'utf8'));
  await writeFile(join(staging, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n--------------------\n\n'));
  const safeInlineScript = text => text.replace(/<\/(script)/gi, '<\\/$1');
  const card = (await cardTemplate()).replace('__PROJECT_VERSION__', manifest.version);
  const grace = safeInlineScript(await readFile(join(root, 'src/send-grace.js'), 'utf8'));
  const injectGrace = html => {
    if (!html.includes('/* send-grace */')) throw new Error('Missing send confirmation placeholder.');
    return html.replace('/* send-grace */', () => grace);
  };
  const tex = inlineTex.outputFiles.find(file => file.path.endsWith('.js'));
  const styles = inlineTex.outputFiles.find(file => file.path.endsWith('.css'));
  if (!tex || !styles || !card.includes('/* inline-tex */') || !card.includes('/* inline-tex-style */')) {
    throw new Error('Missing card formula renderer or styles.');
  }
  const slots = {
    '/* inline-tex-style */': styles.text,
    '/* inline-tex */': safeInlineScript(tex.text),
    '/* inline-format */': safeInlineScript(format.outputFiles[0].text),
    '/* inline-markdown */': safeInlineScript(inlineMarkdown.outputFiles[0].text),
  };
  for (const marker of [...Object.keys(slots), '<!-- replay-navigation -->', '/* replay-client */']) {
    if (!card.includes(marker)) throw new Error('Missing card slot ' + marker);
  }
  await writeFile(join(staging, 'card-renderer.json'), JSON.stringify(slots));
  const [navigation, client, organizer, motion, defaults, pane, viewer, composer, panel] = await Promise.all(
    ['replay.html', 'replay-client.js', 'replay-organizer.js', 'replay-motion.js', 'replay-defaults.js', 'replay-pane.js', 'viewer.html', 'composer.html', 'session-panel.html']
      .map(file => readFile(join(root, 'src', file), 'utf8')));
  const bootstrap = await readFile(join(root, 'src/card-locale.js'), 'utf8');
  const live = injectGrace(card);
  // History shares the renderer but never loads the live permission editor.
  // Strip the marked CSS and JS before localization and minification.
  const reader = client.replace('/* replay-organizer */',()=>organizer).replace('/* replay-motion */',()=>motion)
    .replace('/* replay-defaults */',()=>defaults);
  const withNavigation = (template,script) => template.replace('<!-- replay-navigation -->', () => navigation)
    .replace('/* replay-client */', () => safeInlineScript(script));
  const history = withNavigation(live.replace(/\/\* live-permissions \*\/[\s\S]*?\/\* end-permissions \*\//g, ''),reader);
  const sidebar = withNavigation(live, reader.replace('/* replay-pane */',()=>pane));
  const cards = [['card',live],['replay',history],['pane',sidebar]];
  await Promise.all(cards.map(([name, html]) =>
    writeFile(join(staging, name + '.auto.html'), automaticCard(html, bootstrap))));
  for (const locale of ['zh-CN', 'en']) {
    const suffix = locale === 'en' ? '.en' : '';
    const html = (name, text) => {
      const page = localize(text, locale);
      return writeFile(join(staging, name + suffix + '.html'), cards.some(([id])=>id===name) ? compactCard(page) : page);
    };
    await Promise.all([
      ...cards.map(([name,page])=>html(name,page)), html('viewer', viewer), html('composer', injectGrace(composer)),
      html('session-panel', panel),
    ]);
  }
  await copyFile(join(root, 'src/providers/dsh-readonly.yml'), join(staging, 'dsh-readonly.yml'));
  // Publish only after all entry points and notices have been generated successfully.
  if (portable) {
    const { packageRuntime } = await import('./package-runtime.mjs');
    await packageRuntime(root, staging, output, manifest);
  } else {
    try { await rename(output, previous); oldOutput = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await rename(staging, output); }
    catch (error) { if (oldOutput) { await rename(previous, output); oldOutput = false; } throw error; }
  }
  console.log(`Bundled server and worker with ${packageRoots.size} dependency notices; runtime needs Node.js only.`);
} finally {
  await rm(staging, { recursive: true, force: true });
  if (oldOutput) await rm(previous, { recursive: true, force: true });
}
