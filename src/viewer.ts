import { ui } from './locale.js';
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
import { modelReport, publicTurn, sourceLabel } from './routing.js';
import { restoreTools } from './task-details.js';
import { inspectTurn, traceSummary } from './view-data.js';
import { followAppearance } from './view-appearance.js';

const socket = process.argv[2];
const interactive = socket === '--interact' && !process.send;
if (!socket || (!process.send && !interactive)) throw new Error('Start the viewer through the bridge.');
process.umask(0o077);
const operator: Awaited<ReturnType<typeof import('./interact.js').createInteraction>> | undefined = interactive
  ? await (await import(new URL('./interact.js', import.meta.url).href)).createInteraction(process.argv.slice(3),
    (root: string, state: unknown) => send('panel', { root, state }, 'dashboard'), choose)
  : undefined;
const store = operator?.store ?? new Store(process.cwd());
const uiSuffix = ui('', '.en');
let page = await readFile(new URL('./viewer' + uiSuffix + '.html', import.meta.url), 'utf8');
if (operator) {
  const parts = await Promise.all(['composer', 'session-panel'].map(async name => {
    const html = await readFile(new URL('./' + name + uiSuffix + '.html', import.meta.url), 'utf8');
    const [ui, code] = html.split('<script>');
    if (!ui || !code) throw new Error('Missing interaction panel.');
    return { ui, code: code.replace('</script>', '') };
  }));
  page = page.replace('<!-- operator -->', () => parts.map(p => p.ui).join(''))
    .replace('/* operator */', () => parts.map(p => p.code).join('\n'));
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
const generation = randomBytes(9).toString('base64url');
let dashboardRevision = 0;
const replaying = new Set<ServerResponse>();
function cursor(scope: Feed | 'dashboard') {
  return generation + '-' + (scope === 'dashboard' ? 'd' + dashboardRevision : 's' + scope.revision);
}
function checkpoint(client: ServerResponse, scope: Feed | 'dashboard') {
  if (!client.destroyed) client.write('id: ' + cursor(scope) + '\nevent: checkpoint\ndata: {}\n\n');
}
let selected: string | undefined;
let origin: string;
let opening = false;
const appearance = followAppearance(process.env.CODEX_HOME ?? join(homedir(), '.codex'), prefs => send('appearance', prefs, 'all'));

function send(event: string, data: unknown, source: Feed | 'dashboard' | 'all', target?: ServerResponse) {
  const changed = !target && (event === 'turn' || event === 'trace') && typeof source === 'object';
  let frame: string | undefined;
  function deliver(client: ServerResponse, scope?: Feed | 'dashboard') {
    if (!scope || client.destroyed) return;
    if (source !== 'all' && source !== scope &&
        !(scope === 'dashboard' && source !== 'dashboard' && source.onDashboard)) return;
    frame ??= `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (client.writableLength > 16 * 1024 * 1024) client.destroy();
    else {
      client.write(frame);
      if (changed && !replaying.has(client)) checkpoint(client, scope);
    }
  }
  if (target) deliver(target, clients.get(target));
  else for (const [client, scope] of clients) deliver(client, scope);
}

function metadata(task: Task, delta = false) {
  const { cwd, access, contextMode, sessionPolicy, sessionId, resumeSessionId, effort, model, requestedModel,
    reportedModel, verbosity, reasoningSummary, autoCompactTokens, capabilities, shellNetworkDomains, timeoutSeconds,
    requireVerifiedReadBoundary, startedAt, finishedAt, executionMs, firstEventMs, exitCode, usageReports, operation, compaction } = task;
  return { canSteer: operator && active(task.status) && !!task.steerKey || undefined, interjections: delta ? undefined : task.interjections,
    modelReport: modelReport(task), cwd, access, contextMode, sessionPolicy, sessionId, resumeSessionId, effort, model, requestedModel,
    reportedModel, verbosity, reasoningSummary, autoCompactTokens, capabilities, shellNetworkDomains, timeoutSeconds,
    requireVerifiedReadBoundary, startedAt, finishedAt, executionMs, firstEventMs, exitCode, usageReports, operation, compaction };
}

function visibleTurn(task: Task, feed: Feed) {
  // Only the selected conversation's public execution data. No raw task, environment or in-progress drafts.
  if (!operator) task = publicTurn(task);
  const running = active(task.status);
  return {
    id: task.id, root: task.rootId, round: task.round, parent: task.parentId, name: task.sessionName, preview: feed.preview, sender: sourceLabel(task),
    provider: task.provider, model: task.reportedModel ?? task.model, time: task.createdAt,
    direct: task.privateTurn, redacted: task.privateTurn && !operator ? true : undefined, question: task.prompt, status: running ? 'running' : task.status,
    answer: running ? undefined : task.privateTurn && !operator ? ui('私聊内容已隐藏', 'Private content hidden') : task.result, error: running ? undefined : task.error,
    meta: metadata(task), trace: traceSummary(task),
  };
}

// Watch only the tail of each selected chain. Earlier bodies stay on disk until a page reconnects.
class Feed {
  private watcher?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private queue = Promise.resolve();
  private last = '';
  revision = 0;
  private ids = new Set<string>();
  private tail: string;
  private previous?: string;
  onDashboard = false;
  subscribers = 0;
  token?: string;
  readonly ready: Promise<void>;
  constructor(readonly root: string, anchor: Task, readonly preview?: string) {
    this.tail = anchor.id;
    this.previous = anchor.parentId;
    this.ready = anchor.continuedBy ? store.displayTail(anchor).then(last => {
      this.tail = last.id;
      this.previous = last.parentId;
      return this.refresh();
    }) : this.refresh();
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
        const revision = id + (active(task.status) ? 'running' + !!task.steerKey + (task.interjections?.length ?? 0) : task.status);
        const changed = this.last !== revision;
        const traceChanged = active(task.status) && task.trace && (!task.privateTurn || operator);
        // Even with every socket disconnected, an update invalidates the
        // browser's resume cursor. Avoid preparing any payload while idle.
        if (changed || traceChanged) {
          this.revision++;
          if (this.onDashboard) dashboardRevision++;
        }
        if (changed) {
          this.ids.add(id);
          this.last = revision;
          if (observed) send('turn', visibleTurn(task, this), this);
        } else if (observed && traceChanged) {
          send('trace', { id, meta: metadata(task, true), trace: traceSummary(task) }, this);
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

  // Work backwards from the selected tail. A long answer always survives
  // intact, but earlier turns wait until the reader asks for another page.
  private async recent(client: ServerResponse, before?: Task) {
    const rows = [];
    let chars = 0;
    let id = before ? before.parentId : this.tail;
    let child = before?.id;
    let round = before?.round;
    while (id && rows.length < 8 && !client.destroyed) {
      const task = await store.read(id, this.root);
      if ((child && (task.continuedBy !== child || task.round + 1 !== round)) ||
          (id === this.root) !== !task.parentId) throw new Error('Invalid chain.');
      const row = visibleTurn(task, this);
      chars += row.question.length + (row.answer?.length ?? 0) + (row.error?.length ?? 0);
      if (rows.length && chars > 128 * 1024) break;
      rows.push(row);
      this.ids.add(id);
      child = id;
      round = task.round;
      id = task.parentId;
      if (chars >= 128 * 1024) break;
    }
    return rows.reverse();
  }

  async inspect(client: ServerResponse, id: string, part: string) {
    if (!this.ids.has(id)) throw new Error('Unknown turn.');
    const task = await store.read(id, this.root);
    if (part === 'history') return this.recent(client, task);
    if (task.privateTurn && !operator) throw new Error('Direct turn.');
    if (part === 'tools' || part === 'files') await restoreTools(store.path(id), task, part === 'files');
    return inspectTurn(task, part);
  }

  async replay(client: ServerResponse) {
    for (const row of await this.recent(client)) send('turn', row, this, client);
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
  const anchor = await store.read(id);
  const { rootId } = anchor;
  let existing = feeds.get(rootId);
  let preview: string | undefined;
  if (!existing && !anchor.sessionName) {
    const root = id === rootId ? anchor : await store.read(rootId, rootId);
    if (!root.sessionName && !root.privateTurn) preview = root.prompt.slice(0, 80);
    existing = feeds.get(rootId);
  }
  const feed = existing ?? new Feed(rootId, anchor, preview);
  if (!existing) {
    feeds.set(rootId, feed);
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
    dashboardRevision++;
    for (const [client, scope] of clients) if (scope === 'dashboard') await feed.replay(client);
  }
  if (selected !== rootId) dashboardRevision++;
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
  const query = req.url?.match(/^\/inspect\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/(request|tools|files|history)$/);
  if (query) {
    const auth = req.headers.authorization?.match(/^Bearer ([\w-]{32})$/)?.[1];
    const feed = feeds.get(query[1]!);
    if (!auth || !feed || !(auth === key ? feed.onDashboard : grants.get(auth) === feed)) return denied();
    void feed.inspect(res, query[2]!, query[3]!).then(data => {
      if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    }, denied);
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
  replaying.add(res);
  send('appearance', appearance(), 'all', res);
  res.on('close', () => {
    clients.delete(res);
    replaying.delete(res);
    if (scope === 'dashboard') dashboards--;
    else scope.subscribers--;
    if (!clients.size) scheduleStop();
  });
  void (async () => {
    const revision = cursor(scope);
    const resume = req.headers['last-event-id'] === revision;
    let complete = true;
    if (!resume) for (const feed of scope === 'dashboard' ? feeds.values() : [scope]) {
      if (res.destroyed) return;
      if (scope === 'dashboard' && !feed.onDashboard) continue;
      try { await feed.replay(res); }
      catch { complete = false; send('unavailable', feed.root, feed, res); }
    }
    if (operator) for (const [root, state] of operator.panels) send('panel', { root, state }, 'dashboard', res);
    const focus = scope === 'dashboard' ? selected : scope.root;
    if (!resume && focus) send('focus', focus, scope, res);
    replaying.delete(res);
    if (complete && revision === cursor(scope)) checkpoint(res, scope);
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
  for (const id of process.argv.slice(3)) await choose(id);
  selected = operator.panels.keys().next().value;
}
scheduleStop();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
http.listen(restore?.port ?? 0, '127.0.0.1', () => {
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No local viewer address.');
  origin = 'http://127.0.0.1:' + address.port;
  if (operator) console.log(ui('本机交互链接，仅供本人打开。关闭终端服务会撤销链接和未发送的排队消息。\n', 'Private local link. Closing the server revokes it and discards queued messages.\n') + origin + '/#' + key);
  else control.listen(socket, () => process.send?.('ready'));
});
