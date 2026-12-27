// Only process trusted source templates at build time. Never scan completed
// pages, rendered Markdown, user data or third-party bundles for translations.
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { transformSync } from 'esbuild';

// Assemble once before localization. The card makes no script requests at runtime.
export async function cardTemplate() {
  const names = ['inline.html', 'card-sync.js', 'card-defaults.js'];
  const [html, sync, defaults] = await Promise.all(names.map(name => readFile(new URL('../src/' + name, import.meta.url), 'utf8')));
  if (!html.includes('/* card-sync */') || !html.includes('/* card-defaults */')) throw Error('Missing card controls.');
  const script = text => text.replace(/<\/script/gi, '<\\/script');
  return html.replace('/* card-sync */', () => script(sync)).replace('/* card-defaults */', () => script(defaults));
}

function scriptFor(code, index) {
  const file = ts.createSourceFile('ui.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  if (file.parseDiagnostics.length) throw new Error(file.parseDiagnostics[0].messageText);
  const pieces = [];
  let offset = 0;
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'ui') {
      const args = node.arguments;
      if (args.length !== 2 || args.some(arg => !ts.isStringLiteralLike(arg) && !ts.isTemplateExpression(arg))) {
        throw new Error('Expected two UI string literals: ' + node.getText(file));
      }
      pieces.push(code.slice(offset, node.getStart(file)), args[index].getText(file));
      offset = node.end;
    } else ts.forEachChild(node, visit);
  }
  visit(file);
  return pieces.join('') + code.slice(offset);
}

export function localize(source, locale = 'zh-CN') {
  const index = locale === 'en' ? 1 : 0;
  if (!source.includes('<script>') && !source.startsWith('<')) return scriptFor(source, index);
  const text = source.replace('<html lang="zh-CN">', '<html lang="' + locale + '">')
    .replace(/\{\{([^{}|<>]+)\|([^{}|<>]+)\}\}/g, (_, zh, en) => index ? en : zh);
  return text.replace(/<script>([\s\S]*?)<\/script>/g, (_, code) => '<script>' + scriptFor(code, index) + '</script>');
}

// Retain the renderer insertion points as legal comments while stripping
// whitespace and comments in our first-party script.
export function compactCard(html) {
  return html.replace(/<script>([\s\S]*?)<\/script>/, (_, source) => {
    const input = source.replace(/\/\* (inline-[\w-]+|replay-client) \*\//g, '/*! $1 */');
    const { code } = transformSync(input, { target: 'es2022', charset: 'utf8', legalComments: 'inline',
      minifyWhitespace: true, minifyIdentifiers: true, minifySyntax: true, sourcefile: 'card.js' });
    const script = code.replace(/\/\*! (inline-[\w-]+|replay-client) \*\//g, '/* $1 */');
    return '<script>' + script + '</script>';
  });
}

// The auto variant waits for the existing handshake before creating controls.
// Bundle each client with the card so local names can be shortened
// without changing references across scripts. Renderer slots are still shared.
export function automaticCard(html, bootstrap) {
  return compactCard(html.replace(/<script>([\s\S]*?)<\/script>/, (_, source) => {
    const [rpc, body] = source.split('/* mount */');
    if (!body) throw new Error('Missing card mount marker');
    return `<script>${rpc}\n${bootstrap}\nfunction mount(){\n${body}\n}</script>`;
  }));
}
