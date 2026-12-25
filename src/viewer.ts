import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { Store } from './store.js';
import { active, type Task } from './types.js';
import { publicTurn, sourceLabel } from './routing.js';
import { messageText } from './harness.js';
import { followAppearance } from './view-appearance.js';

const socket = process.argv[2];
const interactive = socket === '--interact' && !process.send;
if (!socket || (!process.send && !interactive)) throw new Error('Start the viewer through the bridge.');
process.umask(0o077);
const operator: Awaited<ReturnType<typeof import('./interact.js').createInteraction>> | undefined = interactive
  ? await (await import(new URL('./interact.js', import.meta.url).href)).createInteraction(process.argv.slice(3),
    (root: string, state: unknown) => send('panel', { root, state }, 'dashboard'))
  : undefined;
const store = operator?.store ?? new Store(process.cwd());
let page = await readFile(new URL('./viewer.html', import.meta.url), 'utf8');
if (operator) {
  const composer = await readFile(new URL('./composer.html', import.meta.url), 'utf8');
  const [ui, code] = composer.split('<script>');
  if (!ui || !code) throw new Error('Missing interaction panel.');
  page = page.replace('<!-- operator -->', () => ui).replace('/* operator */', () => code.replace('</script>', ''));
}
const inline = page.toString().match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!inline) throw new Error('Missing viewer script.');
const scriptHash = createHash('sha256').update(inline.replace(/\r\n?/g, '\n')).digest('base64');
// A local upgrade can preserve the open tab. The credential is transferred only over parent IPC.
const restore = !operator && process.argv[3] === '--resume-view' ? (await once(process, 'message'))[0] : undefined;
if (restore && (!/^[\w-]{32}$/.test(restore.key) || !Number.isInteger(restore.port) || restore.port < 1024 || restore.port > 65535)) {
  throw new Error('Invalid viewer endpoint.');
}
const key: string = restore?.key ?? randomBytes(24).toString('base64url');
// A dashboard follows explicitly selected feeds. A scoped credential always
// references exactly one Feed, including during replay and future selections.
const clients = new Map<ServerResponse, Feed | 'dashboard'>();
const feeds = new Map<string, Feed>();
const grants = new Map<string, Feed>();
let dashboards = 0;
let selected: string | undefined;
let origin: string;
let opening = false;
const appearance = followAppearance(process.env.CODEX_HOME ?? join(homedir(), '.codex'), prefs => send('appearance', prefs, 'all'));

function send(event: string, data: unknown, source: Feed | 'dashboard' | 'all', target?: ServerResponse) {
  let frame: string | undefined;
  function deliver(client: ServerResponse, scope?: Feed | 'dashboard') {
    if (!scope || client.destroyed) return;
    if (source !== 'all' && source !== scope &&
        !(scope === 'dashboard' && source !== 'dashboard' && source.onDashboard)) return;
    frame ??= `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (client.writableLength > 16 * 1024 * 1024) client.destroy();
    else client.write(frame);
  }
  if (target) deliver(target, clients.get(target));
  else for (const [client, scope] of clients) deliver(client, scope);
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

function turn(task: Task, feed: Feed, target?: ServerResponse) {
  // Only the selected conversation's public execution data. No raw task, environment or in-progress drafts.
  if (!operator) task = publicTurn(task);
  const running = active(task.status);
  send('turn', {
    id: task.id, root: task.rootId, round: task.round, name: task.sessionName, sender: sourceLabel(task),
    provider: task.provider, model: task.reportedModel ?? task.model, time: task.createdAt,
    direct: task.privateTurn, question: task.prompt, status: running ? 'running' : task.status,
    answer: running ? undefined : task.privateTurn && !operator ? '私聊内容已隐藏' : task.result, error: running ? undefined : task.error,
    meta: metadata(task), trace: details(task),
  }, feed, target);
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
  private previous?: string;
  onDashboard = false;
  subscribers = 0;
  token?: string;
  readonly ready: Promise<void>;
  constructor(readonly root: string) {
    this.tail = root;
    this.ready = this.refresh();
  }

  private schedule = () => {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh().catch(() => send('unavailable', this.root, this));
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
          this.watcher.on('error', () => { this.close(); send('unavailable', this.root, this); });
        }
        const task = await store.read(id, this.root);
        if (task.parentId !== this.previous) throw new Error('Invalid chain.');
        if (!task.continuedBy) operator?.observe(task);
        const observed = this.subscribers || (this.onDashboard && dashboards);
        const revision = id + (active(task.status) ? 'running' : task.status);
        if (this.last !== revision) {
          this.ids.add(id);
          this.last = revision;
          this.sentFrame = !!task.trace;
          if (observed) turn(task, this);
        } else if (observed && active(task.status) && task.trace && (!task.privateTurn || operator)) {
          send('trace', { id, meta: metadata(task), trace: details(task, this.sentFrame) }, this);
          this.sentFrame = true;
        }
        if (!task.continuedBy) break;
        if (this.ids.has(task.continuedBy)) throw new Error('Invalid chain.');
        this.watcher.close();
        this.watcher = undefined;
        this.previous = id;
        this.tail = task.continuedBy;
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  async replay(client: ServerResponse) {
    let previous: string | undefined;
    for (const id of [...this.ids]) {
      if (client.destroyed) return;
      const task = await store.read(id, this.root);
      if (task.parentId !== previous) throw new Error('Invalid chain.');
      turn(task, this, client);
      previous = id;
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
  const scoped = id.startsWith('!');
  if (scoped) id = id.slice(1);
  else if (id.startsWith('?')) {
    if (!dashboards) return { idle: true };
    id = id.slice(1);
  }
  const { rootId } = await store.read(id);
  const existing = feeds.get(rootId);
  const feed = existing ?? new Feed(rootId);
  if (!existing) {
    feeds.set(rootId, feed);
    feed.onDashboard = !scoped;
    void feed.ready.catch(() => { feed.close(); feeds.delete(rootId); });
  }
  await feed.ready;
  if (scoped) {
    if (feed.subscribers) return { view_reused: true };
    if (!feed.token) {
      feed.token = randomBytes(24).toString('base64url');
      grants.set(feed.token, feed);
    }
    if (!clients.size) scheduleStop();
    return { view_url: `${origin}/#${feed.token}` };
  }
  if (!feed.onDashboard) {
    feed.onDashboard = true;
    for (const [client, scope] of clients) if (scope === 'dashboard') await feed.replay(client);
  }
  selected = rootId;
  send('focus', selected, 'dashboard');
  if (dashboards) return { view_reused: true };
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
  if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) return denied();
  if (operator && req.method === 'POST' && req.url === '/action' && req.headers.origin === origin
      && req.headers.authorization === 'Bearer ' + key && req.headers['content-type'] === 'application/json') {
    void operator.handle(req, res);
    return;
  }
  if (req.method !== 'GET') return denied();
  if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
  if (req.url && /^\/view-(?:markdown\.js|style\.css|[\w-]+-[A-Z0-9]{8}\.js)$/.test(req.url)) {
    const mime = req.url.endsWith('.css') ? 'text/css' : 'text/javascript';
    void readFile(new URL('.' + req.url, import.meta.url)).then(
      data => res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' }).end(data), denied);
    return;
  }
  const token = req.url?.match(/^\/events\/([\w-]{32})$/)?.[1];
  const scope = token === key ? 'dashboard' : token && grants.get(token);
  if (!scope) return denied();
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.write('retry: 1500\n\n');
  clearTimeout(idle);
  if (scope === 'dashboard') { opening = false; dashboards++; }
  else scope.subscribers++;
  clients.set(res, scope);
  send('appearance', appearance(), 'all', res);
  res.on('close', () => {
    clients.delete(res);
    if (scope === 'dashboard') dashboards--;
    else scope.subscribers--;
    if (!clients.size) scheduleStop();
  });
  void (async () => {
    for (const feed of scope === 'dashboard' ? feeds.values() : [scope]) {
      if (res.destroyed) return;
      if (scope === 'dashboard' && !feed.onDashboard) continue;
      try { await feed.replay(res); }
      catch { send('unavailable', feed.root, feed, res); }
    }
    if (operator) for (const [root, state] of operator.panels) send('panel', { root, state }, 'dashboard', res);
    const focus = scope === 'dashboard' ? selected : scope.root;
    if (focus) send('focus', focus, scope, res);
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
  if (control.listening) control.close();
  http.close();
  for (const feed of feeds.values()) feed.close();
  for (const client of clients.keys()) client.end();
  http.closeAllConnections();
}
let idle: NodeJS.Timeout;
function scheduleStop() {
  if (clients.size) return;
  clearTimeout(idle);
  // The listening sockets keep the live viewer up. Closing a stream during shutdown
  // must not keep the old process alive for a second idle grace period.
  idle = setTimeout(stop, 90_000).unref();
}
if (operator) {
  for (const root of operator.panels.keys()) await choose(root);
  selected = operator.panels.keys().next().value;
}
scheduleStop();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
http.listen(restore?.port ?? 0, '127.0.0.1', () => {
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No local viewer address.');
  origin = 'http://127.0.0.1:' + address.port;
  if (operator) console.log('本机交互链接，仅供本人打开。关闭终端服务会撤销链接和未发送的排队消息。\n' + origin + '/#' + key);
  else control.listen(socket, () => process.send?.('ready'));
});
