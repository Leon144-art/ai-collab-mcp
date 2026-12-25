import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { cliEnvironment } from './cli-environment.js';
import { cliBinary } from './settings.js';

export const effortPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
type Cli = 'claude' | 'antigravity';
export type ReadHelp = (command: string, env: NodeJS.ProcessEnv) => Promise<string>;

const run = promisify(execFile);
const readHelp: ReadHelp = async (command, env) => {
  const { stdout, stderr } = await run(command, ['--help'], {
    env: { ...env, NO_COLOR: '1', COLUMNS: '220' },
    timeout: 3000, maxBuffer: 256 * 1024, killSignal: 'SIGKILL',
  });
  return stdout + '\n' + stderr;
};

// Only consume a complete choice list belonging to --effort, including wrapped lines.
export function parseEffortHelp(help: string): string[] | undefined {
  const lines = stripVTControlCharacters(help).split(/\r?\n/);
  const start = lines.findIndex(line => /^\s*(?:-\w,\s*)?--effort(?:\s|=|$)/.test(line));
  if (start === -1) return;
  let option = lines[start]!;
  for (const line of lines.slice(start + 1, start + 6)) {
    if (!/^\s+\S/.test(line) || /^\s+-/.test(line)) break;
    option += ' ' + line.trim();
  }
  for (const match of option.matchAll(/\(([^()]+)\)|\[([^\[\]]+)\]|<([^<>]+)>/g)) {
    const list = match[1] ?? match[2] ?? match[3]!;
    const choices = list.replace(/^(?:choices|options|one of):?\s+/i, '').split(/[,|]/)
      .map(value => value.trim().replace(/^or\s+/i, '').replace(/^["']|["']$/g, ''));
    if (choices.length > 1 && choices.every(value => effortPattern.test(value))) return [...new Set(choices)];
  }
}

// At most one in-flight probe per provider. No timers, polling or model requests.
export class CliEfforts {
  private readonly cache = new Map<Cli, { revision: string; expires: number; value: Promise<string[] | undefined> }>();
  constructor(private readonly env: NodeJS.ProcessEnv, private readonly read: ReadHelp = readHelp) {}

  async get(provider: Cli): Promise<string[] | undefined> {
    const command = cliBinary(provider, this.env);
    let revision = command;
    if (isAbsolute(command)) {
      const file = await stat(command, { bigint: true }).catch(() => undefined);
      revision += file ? '/' + file.ino + '/' + file.mtimeNs + '/' + file.ctimeNs + '/' + file.size : '/missing';
    }
    const previous = this.cache.get(provider);
    if (previous?.revision === revision && previous.expires > performance.now()) return previous.value;
    const value = this.read(command, cliEnvironment(provider, this.env)).then(parseEffortHelp).catch(() => undefined);
    const entry = { revision, expires: Infinity, value };
    this.cache.set(provider, entry);
    void value.then(levels => { entry.expires = performance.now() + (levels ? 300_000 : 5_000); });
    return value;
  }
}
