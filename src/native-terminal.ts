import { execFile, spawn } from 'node:child_process';
import { lstat, unlink } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { NativeRequest } from './native-view.js';

// One passive terminal per conversation. No prompts, model arguments or keys
// are typed into a shell. Only the new tab runs this fixed command.
const openWindow = `on run argv
  set quotedDirectory to quoted form of item 1 of argv
  tell application "Terminal"
    set t to do script (" cd " & quotedDirectory & " && /bin/stty -echo -opost -ixon && exec /usr/bin/nc -d -l -k -U ./view.sock")
    try
      set number of columns of t to 94
      set number of rows of t to 32
      set custom title of t to "AI Collab"
    end try
    activate
  end tell
end run`;

function connect(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection('./view.sock');
    socket.once('connect', () => resolve(socket));
    socket.on('error', reject);
  });
}

export async function openTerminal(rootId: string, signal: AbortSignal) {
  if (!/^[a-f0-9-]{36}$/.test(rootId)) throw new Error('Invalid terminal conversation.');
  const dir = join(process.env.AI_COLLAB_STATE_DIR!, rootId);
  const mode = await lstat(dir);
  if (!mode.isDirectory() || mode.uid !== process.getuid!() || (mode.mode & 0o077) || /[\x00-\x1f]/.test(dir)) {
    throw new Error('A private task directory is required for the terminal.');
  }
  // Relative Unix socket names also work in deeply nested installation paths.
  // This is a dedicated one-turn process. The CLI gets its own original cwd.
  process.chdir(dir);
  try { return await connect(); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ECONNREFUSED' && (await lstat('view.sock')).isSocket()) await unlink('view.sock');
    else if (code !== 'ENOENT') throw error;
  }
  signal.throwIfAborted();
  try { await promisify(execFile)('/usr/bin/osascript', ['-e', openWindow, dir], { timeout: 15000, signal }); }
  catch (error) {
    const reason = (error as Error & { stderr?: string }).stderr?.trim().slice(-240);
    throw new Error('Could not open Terminal.app. No prompt was sent. ' + (reason || 'Check macOS Automation permission.'));
  }
  for (let i = 0; i < 36; i++) {
    try { return await connect(); }
    catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(Math.min(25 * (i + 1), 200), undefined, { signal });
    }
  }
  throw new Error('Terminal.app did not connect. No prompt was sent.');
}

// macOS ships Expect. It gives the CLI a real PTY, with the worker as its
// only input source. The terminal receives the original CLI byte stream.
const relay = `set stty_init "rows 32 columns 94"
set cmd {}
for {set i 0} {$i < $env(AIC_ARG_COUNT)} {incr i} {
  lappend cmd $env(AIC_ARG_$i)
  unset env(AIC_ARG_$i)
}
unset env(AIC_ARG_COUNT)
spawn -noecho {*}$cmd
puts stderr [exp_pid]
set ch [exp_open]
fconfigure $ch -translation binary -buffering none -blocking 0
fconfigure stdin -translation binary -buffering none -blocking 0
fconfigure stdout -translation binary -buffering none
fileevent stdin readable {
  set data [read stdin]
  if {[eof stdin]} {exit 0}
  puts -nonewline $ch $data
}
fileevent $ch readable {
  if {[catch {read $ch} data]} {exit 0}
  puts -nonewline stdout $data
  if {[eof $ch]} {exit 0}
}
vwait forever`;

export function startTerminalCli(request: NativeRequest, cwd: string, display: Socket, extra: NodeJS.ProcessEnv) {
  const argv = [request.command, ...request.args];
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra, TERM: 'xterm-256color', COLUMNS: '94', LINES: '32', AIC_ARG_COUNT: String(argv.length) };
  // Only the display driver needs the socket directory and pre-send policy check.
  delete env.AI_COLLAB_STATE_DIR;
  delete env.AI_COLLAB_MODEL_POLICY_FILE;
  argv.forEach((arg, index) => { env['AIC_ARG_' + index] = arg; });
  const child = spawn('/usr/bin/expect', ['-N', '-n', '-c', relay], { cwd, env });
  let pid: number | undefined;
  child.stderr.once('data', chunk => {
    const line = String(chunk).split('\n', 1)[0];
    if (line && /^\d+$/.test(line)) pid = Number(line);
  });
  child.stdin.on('error', () => {}); // Report an early CLI exit via close.
  child.stdout.pipe(display, { end: false });
  display.once('close', () => child.stdout.resume());
  return {
    child,
    close() {
      child.stdout.unpipe(display);
      child.stdout.resume();
      if (child.exitCode === null && child.signalCode === null && pid) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* PTY already closed */ }
      }
      child.stdin.end();
    },
  };
}
