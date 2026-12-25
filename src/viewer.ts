import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { Store } from './store.js';
import { active, type Task } from './types.js';
import { messageText } from './harness.js';
import { followAppearance } from './view-appearance.js';

const socket = process.argv[2];
if (!socket || !process.send) throw new Error('Start the viewer through the bridge.');
process.umask(0o077);
const store = new Store(process.cwd());
const page = await readFile(new URL('./viewer.html', import.meta.url));
const inline = page.toString().match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!inline) throw new Error('Missing viewer script.');
const scriptHash = createHash('sha256').update(inline.replace(/\r\n?/g, '\n')).digest('base64');
// A local upgrade can preserve the open tab. The credential is transferred only over parent IPC.
const restore = process.argv[3] === '--resume-view' ? (await once(process, 'message'))[0] : undefined;
if (restore && (!/^[\w-]{32}$/.test(restore.key) || !Number.isInteger(restore.port) || restore.port < 1024 || restore.port > 65535)) {
  throw new Error('Invalid viewer endpoint.');
}
const key: string = restore?.key ?? randomBytes(24).toString('base64url');
const clients = new Set<ServerResponse>();
const feeds = new Map<string, Feed>();
let selected: string | undefined;
let origin: string;
let opening = false;
const appearance = followAppearance(process.env.CODEX_HOME!, prefs => send('appearance', prefs));

function send(event: string, data: unknown, target?: ServerResponse) {
  if (!target && !clients.size) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of target ? [target] : clients) {
    if (client.destroyed) continue;
    if (client.writableLength > 16 * 1024 * 1024) client.destroy();
    else client.write(frame);
  }
}

function metadata(task: Task) {
  const { cwd, access, contextMode, sessionPolicy, sessionId, resumeSessionId, effort, model, requestedModel,
    reportedModel, verbosity, reasoningSummary, autoCompactTokens, capabilities, shellNetworkDomains, timeoutSeconds,
    requireVerifiedReadBoundary, startedAt, finishedAt, executionMs, firstEventMs, exitCode, usageReports, operation, compaction } = task;
  return { cwd, access, contextMode, sessionPolicy, sessionId, resumeSessionId, effort, model, requestedModel,
    reportedModel, verbosity, reasoningSummary, autoCompactTokens, capabilities, shellNetworkDomains, timeoutSeconds,
    requireVerifiedReadBoundary, startedAt, finishedAt, executionMs, firstEventMs, exitCode, usageReports, operation, compaction };
}

function details(task: Task, incremental = false) {
  const captured = task.trace;
  if (!captured) return { source: active(task.status) ? 'pending' : 'legacy', context: task.context };
  const { source, toolsRecorded, tools, omitted, heading, injection, input, command, args } = captured;
  const calls = { source, toolsRecorded, tools, omitted, details: !!task.captureDetails };
  if (incremental) return calls;
  return { ...calls, heading, injection, context: task.context, command, args, input: input ?? messageText(task, captured) };
}

function turn(task: Task, target?: ServerResponse) {
  // Only the selected conversation's public execution data. No raw task, environment or in-progress drafts.
  const running = active(task.status);
  send('turn', {
    id: task.id, root: task.rootId, round: task.round, name: task.sessionName,
    provider: task.provider, model: task.reportedModel ?? task.model, time: task.createdAt,
    question: task.prompt, status: running ? 'running' : task.status,
    answer: running ? undefined : task.result, error: running ? undefined : task.error,
    meta: metadata(task), trace: details(task),
  }, target);
}

// Watch only the tail of each selected chain. Earlier bodies stay on disk until a page reconnects.
class Feed {
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private queue = Promise.resolve();
  private last = '';
  private sentFrame = false;
  private ids = new Set<string>();
  private tail: string;
  constructor(readonly root: string) { this.tail = root; }

  private schedule = () => {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh().catch(() => send('unavailable', this.root));
    }, 60);
  };

  refresh() {
    const next = this.queue.then(async () => {
      for (;;) {
        const id = this.tail;
        if (!this.watcher) {
          // Register before the read: task.json is replaced atomically.
          this.watcher = watch(store.path(id), (_, file) => {
            if (!file || file === 'task.json') this.schedule();
          });
          this.watcher.on('error', () => { this.close(); send('unavailable', this.root); });
        }
        const task = await store.read(id);
        if (task.rootId !== this.root || (id !== this.root && !this.ids.has(task.parentId ?? ''))) throw new Error('Invalid chain.');
        const revision = id + (active(task.status) ? 'running' : task.status);
        if (this.last !== revision) {
          this.ids.add(id);
          this.last = revision;
          this.sentFrame = !!task.trace;
          if (clients.size) turn(task);
        } else if (clients.size && active(task.status) && task.trace) {
          send('trace', { id, meta: metadata(task), trace: details(task, this.sentFrame) });
          this.sentFrame = true;
        }
        if (!task.continuedBy) break;
        if (this.ids.has(task.continuedBy)) throw new Error('Invalid chain.');
        this.watcher.close();
        this.watcher = undefined;
        this.tail = task.continuedBy;
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  async replay(client: ServerResponse) {
    for (const id of [...this.ids]) {
      if (client.destroyed) return;
      const task = await store.read(id);
      if (task.rootId === this.root) turn(task, client);
    }
  }

  close() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.watcher?.close();
    this.watcher = undefined;
  }
}

async function choose(id: string) {
  if (id.startsWith('?')) {
    if (!clients.size) return { idle: true };
    id = id.slice(1);
  }
  const { rootId } = await store.read(id);
  let feed = feeds.get(rootId);
  if (!feed) {
    feed = new Feed(rootId);
    feeds.set(rootId, feed);
    try { await feed.refresh(); }
    catch (error) { feed.close(); feeds.delete(rootId); throw error; }
  }
  selected = rootId;
  send('focus', selected);
  if (clients.size) return { view_reused: true };
  if (opening) return { view_pending: true };
  opening = true;
  scheduleStop();
  return { view_url: `${origin}/#${key}` };
}

const http = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'sha256-${scriptHash}'; font-src data:; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
  const denied = () => res.writeHead(404).end();
  if (req.method !== 'GET' || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) return denied();
  if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
  if (req.url && /^\/view-(?:markdown\.js|style\.css|[\w-]+-[A-Z0-9]{8}\.js)$/.test(req.url)) {
    const mime = req.url.endsWith('.css') ? 'text/css' : 'text/javascript';
    void readFile(new URL('.' + req.url, import.meta.url)).then(
      data => res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' }).end(data), denied);
    return;
  }
  if (req.url !== '/events/' + key) return denied();
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.write('retry: 1500\n\n');
  clearTimeout(idle);
  opening = false;
  clients.add(res);
  send('appearance', appearance(), res);
  res.on('close', () => { clients.delete(res); if (!clients.size) scheduleStop(); });
  void (async () => {
    for (const feed of feeds.values()) {
      if (res.destroyed) return;
      try { await feed.replay(res); }
      catch { send('unavailable', feed.root, res); }
    }
    if (selected) send('focus', selected, res);
  })();
});

const control = createSocket({ allowHalfOpen: true }, client => {
  let id = '';
  client.on('error', () => client.destroy());
  client.setTimeout(3000, () => client.destroy());
  client.on('data', data => { id += data; if (id.length > 37) client.destroy(); });
  client.on('end', () => {
    void choose(id).then(result => client.end(JSON.stringify(result)), () => client.end('{}'));
  });
});
function stop() {
  clearTimeout(idle);
  control.close();
  http.close();
  for (const feed of feeds.values()) feed.close();
  for (const client of clients) client.end();
  http.closeAllConnections();
}
let idle: NodeJS.Timeout;
function scheduleStop() {
  clearTimeout(idle);
  // The listening sockets keep the live viewer up. Closing a stream during shutdown
  // must not keep the old process alive for a second idle grace period.
  idle = setTimeout(stop, 90_000).unref();
}
scheduleStop();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
http.listen(restore?.port ?? 0, '127.0.0.1', () => {
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No local viewer address.');
  origin = 'http://127.0.0.1:' + address.port;
  control.listen(socket, () => process.send?.('ready'));
});
