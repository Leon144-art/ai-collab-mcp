import { ui } from './locale.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmdirSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import type { Task } from './types.js';

type Input = { source: 'user' | 'card'; prompt: string };
const windows = process.platform === 'win32';
const pathFor = (key: string) => windows ? '\\\\.\\pipe\\ai-collab-' + key : '/tmp/ai-collab-' + key + '/input';
const uncertain = () => ui('未确认同轮插话，请检查原会话。不会自动重试或另开一轮。', 'Delivery could not be confirmed. Check the original session. No automatic retry or new turn.');

// The task directory can exceed Unix socket path limits. Use a private, short-lived
// directory and a random capability kept only in the worker's local task record.
export function listenForSteer(task: Task, dirty: () => void, submit: (data: Input, reply: (ok: boolean) => void) => Promise<void>) {
  const key = randomUUID();
  const dir = '/tmp/ai-collab-' + key;
  if (!windows) mkdirSync(dir, { mode: 0o700 });
  let closed = false, busy = false;
  const cleanup = () => { if (!windows) try { rmdirSync(dir); } catch { /* Best effort after socket close. */ } };
  const server = createServer({ allowHalfOpen: true }, socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(6500, () => socket.destroy());
    let body = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      body += chunk;
      if (body.length > 26000) socket.destroy();
    });
    socket.on('end', () => {
      let data;
      try { data = JSON.parse(body); } catch { socket.destroy(); return; }
      if (closed || busy || data?.key !== key || data.task !== task.id || !['user','card'].includes(data.source) ||
          typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 4000 ||
          (task.interjections?.length ?? 0) >= 16) { socket.end('no'); return; }
      busy = true;
      const reply = (ok: boolean) => {
        busy = false;
        if (ok) {
          (task.interjections ??= []).push({ source: data.source, prompt: data.prompt, at: new Date().toISOString() });
          if (task.interjections.length >= 16) delete task.steerKey;
          dirty();
        }
        socket.end(ok ? 'ok' : 'no');
      };
      void submit(data, reply).catch(() => reply(false));
    });
  });
  server.maxConnections = 4;
  server.once('error', () => { delete task.steerKey; dirty(); cleanup(); });
  server.once('close', cleanup);
  server.listen(pathFor(key), () => {
    if (closed) { server.close(); return; }
    task.steerKey = key;
    dirty();
  });
  return () => {
    closed = true;
    delete task.steerKey;
    server.close();
  };
}

export async function sendSteer(task: Task, input: Input, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const key = task.steerKey;
  if (!key || !/^[a-f0-9-]{36}$/.test(key)) throw new Error(ui('本轮暂不可插话，请刷新。', 'Input is unavailable for this turn. Refresh to check.'));
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ path: pathFor(key), signal });
    const fail = () => { socket.destroy(); reject(new Error(uncertain())); };
    socket.on('error', fail);
    socket.setTimeout(6000, fail);
    socket.once('connect', () => socket.end(JSON.stringify({ key, task: task.id, ...input })));
    let status = '';
    socket.on('data', chunk => { status += chunk; if (status.length > 2) fail(); });
    socket.once('end', () => status === 'ok' ? resolve() : fail());
  });
}
