import { mkdtemp, opendir, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import type { NativeRequest } from '../native-view.js';
import { ModelPolicy } from '../model-policy.js';
import { openTerminal, startTerminalCli } from '../native-terminal.js';
import { AgyTurn, transcriptPath, transcriptSize } from './agy-turn.js';
import { object, string } from './protocol.js';

type Status = Record<string, unknown>;
const emit = (event: object) => process.stdout.write(JSON.stringify(event) + '\n');

async function emptyWorkspace(cwd: string) {
  const dir = await opendir(cwd);
  try { return await dir.read() === null; } finally { await dir.close(); }
}

// A session-only statusLine command connects here. Never serialize the entire
// payload: it can include email, account quota and unrelated workspace data.
function receive(socket: Socket, update: (status: Status) => void) {
  let data = '';
  socket.setEncoding('utf8').setTimeout(2500, () => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', function consume(chunk) {
    data += chunk;
    if (data.length > 128 * 1024) return socket.destroy();
    let status;
    try { status = object(JSON.parse(data)); } catch { return; }
    socket.off('data', consume);
    socket.end('AI Collab · 只读旁看\n');
    if (status) update(status);
  });
}

async function run(request: NativeRequest) {
  const input = request.input.replace(/\r\n?/g, '\n');
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(input) || /^[!/]/.test(input.trimStart())) {
    throw new Error('Native input cannot contain control keys or begin with a CLI command. Use view:true or false.');
  }
  const cwd = process.cwd();
  const home = resolve(process.env.AGY_CONFIG_DIR || join(homedir(), '.gemini/antigravity-cli'));
  const resumed = request.resumeSessionId;
  const previous = resumed ? transcriptPath(home, resumed) : undefined;
  const abort = new AbortController();
  const { signal } = abort;
  let display: Socket | undefined;
  let cli: ReturnType<typeof startTerminalCli> | undefined;
  let turn: AgyTurn | undefined;
  let session: string | undefined;
  let active = false;
  let finished = false;
  let idleSince = 0;
  let sent = false;
  const fail = (error: unknown) => abort.abort(error);
  const cancel = () => fail(new Error('Native execution stopped.'));
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);

  async function update(status: Status) {
    if (!cli || active || signal.aborted || finished) return;
    active = true;
    try {
      const state = string(status.agent_state);
      const id = string(status.conversation_id);
      if (state === 'error') throw new Error('Native CLI reported an error. See the terminal for details.');
      if (status.tool_confirmation_pending || state === 'reviewing') {
        throw new Error('The CLI requested approval. No tool or permission was approved by the viewer.');
      }
      if (!turn) {
        if (state !== 'idle' || !object(status.model)?.id || (resumed && !id)) return;
        if ((id || undefined) !== resumed) throw new Error('The CLI opened a different session. No prompt was sent.');
        const start = previous ? await transcriptSize(previous) : 0;
        signal.throwIfAborted();
        turn = new AgyTurn(input, start);
        // Paste to this isolated PTY only. The system shell never receives task text.
        await new Promise<void>((resolve, reject) => cli!.child.stdin.write(
          '\x1b[200~' + input + '\x1b[201~', error => error ? reject(error) : resolve(),
        ));
        await delay(100, undefined, { signal });
        // The window and CLI can take several seconds to open. Check the
        // user's external switch again immediately before pressing Return.
        await new ModelPolicy(process.env.AI_COLLAB_MODEL_POLICY_FILE).assertAllowed('antigravity', request.model, request);
        signal.throwIfAborted();
        cli.child.stdin.write('\r');
        sent = true;
        return;
      }
      if (!id) return;
      if ((session && session !== id) || (resumed && resumed !== id)) throw new Error('Native conversation changed during execution.');
      const path = transcriptPath(home, id);
      if (status.transcript_path !== path) throw new Error('Unexpected native transcript location.');
      if (!session) {
        session = id;
        emit({ event: 'init', conversation_id: id });
      }
      if (state !== 'idle' || status.pending_input_count || status.task_count) { idleSince = 0; return; }
      idleSince ||= Date.now();
      const answer = await turn.read(path);
      if (!answer) {
        if (Date.now() - idleSince > 6000) throw new Error('The CLI is idle without a verified final answer for this turn.');
        return;
      }
      // Leave the actual final TUI frame visible, not its exit/clear sequence.
      await delay(220, undefined, { signal });
      emit({ event: 'init', conversation_id: id, init: { model: answer.model } });
      emit({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: answer.response } });
      finished = true;
      abort.abort();
    } finally { active = false; }
  }

  const dir = await mkdtemp('/tmp/ai-collab-');
  const socketPath = join(dir, 'status');
  const server = createServer(socket => receive(socket, status => { update(status).catch(fail); }));
  const startup = setTimeout(() => {
    if (!session) fail(new Error(sent ? 'The CLI did not confirm submission. Check the native session before retrying.'
      : 'Native CLI did not become ready. Check login and workspace trust. No prompt was sent.'));
  }, 30000);
  try {
    await new Promise<void>((ready, reject) => {
      server.on('error', reject);
      server.listen(socketPath, ready);
    });
    display = await openTerminal(request.rootId, signal);
    signal.throwIfAborted();
    const done = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    cli = startTerminalCli(request, cwd, display, { AI_COLLAB_STATUS_SOCKET: socketPath });
    cli.child.once('error', fail);
    cli.child.once('close', () => fail(new Error('Native CLI exited before confirming the turn.')));
    // The only automated trust choice is for an empty directory. Never accept
    // an existing project's hooks, tool confirmations or account prompts.
    let frame = '';
    cli.child.stdout.on('data', function trust(chunk: Buffer) {
      if (turn || signal.aborted) { cli?.child.stdout.off('data', trust); return; }
      frame = (frame + chunk.toString()).slice(-8192);
      if (!frame.includes('trust this folder')) return;
      const plain = stripVTControlCharacters(frame).replace(/\s+/g, ' ');
      if (!plain.includes('Do you trust the contents of this project?') || !plain.includes('> Yes, I trust this folder')) return;
      cli?.child.stdout.off('data', trust);
      emptyWorkspace(cwd).then(empty => {
        if (!empty || !plain.includes('Accessing workspace: ' + cwd + ' Do you trust')) {
          throw new Error('This workspace requires trust in agy. No project permissions were granted and no prompt was sent.');
        }
        if (!turn && !signal.aborted) cli?.child.stdin.write('\r');
      }).catch(fail);
    });
    await done;
    if (!finished) throw signal.reason;
  } finally {
    clearTimeout(startup);
    cli?.close();
    if (display && !display.destroyed) {
      const lastStatus = finished ? '本轮已结束' : '本轮已停止';
      display.end('\x1b[?25h\x1b[32;1H\x1b[2K\x1b[0m AI Collab · ' + lastStatus + ' · 只读旁看 · Ctrl+C 关闭');
    }
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  await run(JSON.parse(data));
}
main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Native execution failed.');
  process.exitCode = 1;
});
