import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, parse } from 'node:path';
import type { Task } from './types.js';
import { spawn } from 'node:child_process';
import { ui } from './locale.js';

// No prompts, file paths or model text in argv. Default and timeout are both cancel.
export async function confirmLocal(message: string, heading: string, button: string, signal?: AbortSignal) {
  if (process.platform !== 'darwin' || signal?.aborted) return false;
  const confirm = JSON.stringify(button);
  const title = JSON.stringify(heading);
  const cancel = JSON.stringify(ui('取消', 'Cancel'));
  const script = [
    'const app = Application.currentApplication(); app.includeStandardAdditions = true;',
    'const answer = app.displayDialog(' + JSON.stringify(message) +
    `, {withTitle:${title}, buttons:[${cancel},${confirm}], defaultButton:1, cancelButton:1, givingUpAfter:90});`,
    `answer.buttonReturned === ${confirm} && !answer.gaveUp ? "accepted" : "rejected";`,
  ].join('\n');
  return new Promise<boolean>(resolve => {
    const p = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
      stdio: ['pipe','pipe','ignore'], timeout: 95000, signal,
    });
    let result = '';
    p.stdout.on('data', chunk => { result += chunk; });
    p.on('error', () => resolve(false));
    p.stdin.on('error', () => resolve(false));
    p.on('close', code => resolve(code === 0 && result.trim() === 'accepted'));
    p.stdin.end(script);
  });
}

// Only literal native permission targets. Resolve links before showing the operator the actual grant.
export async function readTargets(paths: string[]) {
  const result = await Promise.all([...new Set(paths)].map(async name => {
    if (!isAbsolute(name)) throw Error('Use an absolute read path.');
    const path = await realpath(name);
    if (path === parse(path).root || path !== path.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}*?()[\]{}\\,]/u.test(path))
      throw Error('Invalid or ambiguous permission target.');
    const info = await stat(path);
    if (!info.isFile() && !info.isDirectory()) throw Error('Expected an existing file or directory.');
    return { path, directory: info.isDirectory() };
  }));
  if (JSON.stringify(result).length > 1400) throw Error('Too many paths for a single confirmation.');
  return result;
}
export async function verifyTargets(targets: NonNullable<Task['readPaths']>) {
  const current = await readTargets(targets.map(x => x.path));
  if (JSON.stringify(current) !== JSON.stringify(targets)) throw Error('Permission target changed. Submit again.');
}

export type Identity = Pick<Task, 'provider'|'cwd'|'model'|'contextMode'> & Partial<Pick<Task,'rootId'|'round'>>;
export async function approveAction(target: Identity, detail: string, signal?: AbortSignal) {
  const recipient = target.provider + ' / ' + target.model;
  const text = [target.rootId ? recipient + ' · ' + target.rootId.slice(0,8) : recipient, target.cwd, '', detail].join('\n');
  if (text.split('\n').length > 22 || text.length > 1800 || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(text) || /\p{Cc}/u.test(text.replaceAll('\n','')) || /[\r\n]/.test(target.cwd)) return false;
  return confirmLocal(text, ui('AI Collab · 权限申请','AI Collab · Permission request'), ui('允许','Allow'), signal);
}
