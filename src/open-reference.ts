import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileReference } from './file-reference.js';

function inside(root: string, file: string) {
  const part = relative(root, file);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

// Accept only a complete destination quoted in this turn, never a prefix
// or a shorter path supplied by the caller. No file contents are read.
function quoted(text: string, href: string) {
  const decoded = decodeURI(href);
  for (const value of new Set([href, decoded])) {
    let index = -1;
    while ((index = text.indexOf(value, index + 1)) >= 0) {
      const left = text[index - 1], right = text[index + value.length];
      if (left === '(' && right === ')' || left === '<' && right === '>') return true;
      if (!/\s/.test(value) && (!left || /[\s（：]/u.test(left)) && (!right || /[\s，。；：）]/u.test(right))) return true;
    }
  }
  return false;
}

export async function openReference(root: string, cwd: string, body: string, href: string, signal: AbortSignal) {
  const ref = fileReference(href);
  if (!ref || !isAbsolute(root) || !isAbsolute(cwd) || !quoted(body, href)) throw Error('Invalid reference');
  if (/^[a-z]:\//i.test(ref.file) && !isAbsolute(ref.file)) throw Error('Unsupported drive path');
  const [base, project] = await Promise.all([realpath(root), realpath(cwd)]);
  if (base === resolve(base, '..') || base === homedir() || !inside(base, project)) throw Error('Invalid workspace');
  const candidate = resolve(cwd, ref.file);
  if (!inside(cwd, candidate)) throw Error('Outside workspace');
  const path = await realpath(candidate);
  if (!inside(project, path) || !(await stat(path)).isFile()) throw Error('Not a project file');
  signal.throwIfAborted();
  const target = ref.line ? path + ':' + ref.line + (ref.column ? ':' + ref.column : '') : path;
  await promisify(execFile)('code', ref.line ? ['--goto', target] : [target], {
    timeout: 10000, signal, maxBuffer: 65536, windowsHide: true,
  });
}
