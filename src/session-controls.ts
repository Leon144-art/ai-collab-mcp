import type { Invocation, Provider, ProviderEvent, Settings, Task } from './types.js';

export type SessionOperation = 'compact';
export interface ControlUpdate {
  event: ProviderEvent;
  send?: string;
  finish?: boolean;
  ready?: boolean;
  prepare?: (write: (line: string) => void) => Promise<string>;
}
export interface ControlDriver {
  invocation: Invocation;
  keepInputOpen: boolean;
  close?(): void;
  steer?(text: string, reply: (ok: boolean) => void): string;
  handle(line: string): ControlUpdate;
}

// Discovery is static metadata: no CLI launch, configuration scan or model request.
interface CompactAdapter {
  checked_with: string;
  protocol: string;
  options: Record<string, string>;
  context_modes: readonly Task['contextMode'][];
  note: string;
  load(): Promise<{ createDriver(task: Task, settings: Settings): ControlDriver }>;
}
const adapters: Partial<Record<Provider, CompactAdapter>> = {
  codex: {
    checked_with: 'Codex CLI 0.172.0, darwin, 2026-11-30',
    protocol: 'app-server: thread/compact/start',
    options: {},
    context_modes: ['native'],
    note: 'Codex app-server lacks the exec adapter\'s ignore-user-config/ignore-rules flags. Clean sessions are refused rather than silently loading native customization.',
    load: () => import('./providers/session-codex.js'),
  },
  claude: {
    checked_with: 'Claude Code 2.1.332, darwin, 2026-11-30',
    protocol: 'print: resume + /compact',
    options: { focus: 'optional single-line string, at most 4000 characters' },
    context_modes: ['clean', 'native'],
    note: 'Uses safe mode and disables model tools; completion requires a manual compact_boundary event, not a success message alone.',
    load: () => import('./providers/session-claude.js'),
  },
};

export function describeSessionControl(provider: Provider, operation: SessionOperation = 'compact') {
  const adapter = adapters[provider];
  if (!adapter || operation !== 'compact') return { provider, operation, implementation: 'not_integrated' };
  return { provider, operation, implementation: 'integrated', verification: 'protocol_checked_model_run_not_tested',
    checked_with: adapter.checked_with,
    protocol: adapter.protocol, options: adapter.options, context_modes: adapter.context_modes, note: adapter.note,
    entry: 'control_session', preserves_session: true, may_use_model_quota: true };
}

export function validateSessionControl(provider: Provider, operation: SessionOperation, options: Record<string, unknown>, contextMode: Task['contextMode']) {
  if (operation !== 'compact') throw new Error(`Session operation is not integrated: ${operation}`);
  const adapter = adapters[provider];
  if (!adapter) throw new Error(`${provider} session operation is not integrated: ${operation}`);
  if (!adapter.context_modes.includes(contextMode)) throw new Error(`${provider} compact cannot preserve ${contextMode} context with this native interface. Query its operation capability; no automatic native-mode fallback is allowed.`);
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(adapter.options, key)) throw new Error(`Unsupported ${provider} compact option: ${key}`);
  }
  if (options.focus !== undefined && (typeof options.focus !== 'string' || options.focus.length > 4000 || /[\r\n]/.test(options.focus))) {
    throw new Error('compact focus must be a single-line string of at most 4000 characters.');
  }
  return adapter;
}

export async function sessionControlDriver(task: Task, settings: Settings): Promise<ControlDriver> {
  const adapter = validateSessionControl(task.provider, task.operation!, task.controlOptions ?? {}, task.contextMode);
  return (await adapter.load()).createDriver(task, settings);
}
