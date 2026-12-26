import { currentLocale, ui } from './locale.js';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, unlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Store } from './store.js';

type View = { view_url: string } | { view_reused: true } | { view_pending: true } | { view_error: string };

// Only the private local socket can select a conversation. The web endpoint is read-only.
function select(socket: string, id: string): Promise<View | undefined> {
  return new Promise((resolve, reject) => {
    const client = createConnection(socket, () => client.end(id));
    let response = '';
    client.setEncoding('utf8');
    client.setTimeout(2500, () => client.destroy(new Error('Viewer timed out.')));
    client.on('data', data => { response += data; });
    client.on('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) resolve(undefined);
      else reject(error);
    });
    client.on('end', () => {
      try {
        const result = JSON.parse(response);
        if (result.idle === true && id.startsWith('?')) resolve(undefined);
        else if (result.view_reused === true) resolve({ view_reused: true });
        else if (result.view_pending === true) resolve({ view_pending: true });
        else if (typeof result.view_url === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}\/#[\w-]{32}$/.test(result.view_url)) {
          resolve({ view_url: result.view_url });
        } else reject(new Error('Viewer could not select this conversation.'));
      } catch (error) { reject(error); }
    });
  });
}

async function launch(dir: string, socket: string) {
  const child = fork(new URL('./viewer.js', import.meta.url), [socket], {
    cwd: dir, detached: true, stdio: 'ignore', execArgv: [],
    env: { AI_COLLAB_LOCALE: currentLocale(), SystemRoot: process.env.SystemRoot, CODEX_HOME: process.env.CODEX_HOME || join(homedir(), '.codex') },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Viewer startup timed out.')), 3000);
      const fail = () => { clearTimeout(timer); reject(new Error('Viewer failed to start.')); };
      child.once('error', fail);
      child.once('exit', fail);
      child.once('message', () => { clearTimeout(timer); resolve(); });
    });
  } catch (error) { child.kill(); throw error; }
  finally { if (child.connected) child.disconnect(); child.unref(); }
}

async function endpoint(dir: string) {
  const uiSuffix = ui('', '.en');
  const direct = join(dir, '.viewer' + uiSuffix + '.sock');
  if (process.platform !== 'win32' && Buffer.byteLength(direct) < 104) return direct;
  const name = 'ai-collab-' + createHash('sha256').update(dir + uiSuffix).digest('base64url').slice(0, 32);
  if (process.platform === 'win32') return '\\\\.\\pipe\\' + name;
  // macOS limits Unix socket names to 103 bytes. Only use a private, user-owned temporary directory.
  const temp = await lstat(tmpdir());
  const short = join(tmpdir(), name);
  if (!temp.isDirectory() || temp.uid !== process.getuid?.() || (temp.mode & 0o077) || Buffer.byteLength(short) >= 104) {
    throw new Error('Viewer needs a shorter private socket path.');
  }
  return short;
}

export async function showTask(store: Store, id: string, mode: 'dashboard' | 'connected' | 'conversation' = 'dashboard'): Promise<View | undefined> {
  try {
    store.path(id);
    const socket = await endpoint(store.dir);
    // The private control socket, never an HTTP request, chooses the grant.
    const selection = mode === 'conversation' ? '!' + id : id;
    const existing = await select(socket, mode === 'connected' ? '?' + id : selection);
    if (existing || mode === 'connected') return existing;
    // Serialize cold starts across MCP clients. The viewer never acquires the task lock.
    return await store.locked(async () => {
      const concurrent = await select(socket, selection);
      if (concurrent) return concurrent;
      if (process.platform !== 'win32') {
        const old = await lstat(socket).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (old?.isSocket()) await unlink(socket);
        else if (old) throw new Error('Viewer socket path is occupied.');
      }
      await launch(store.dir, socket);
      return (await select(socket, selection)) ?? { view_error: 'Viewer disconnected.' };
    });
  } catch (error) {
    // A display failure must never provoke a retry of a successful model call.
    return { view_error: (error as Error).message };
  }
}
