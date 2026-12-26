import { cliEnvironment } from '../cli-environment.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { count, object, string, type Adapter } from './protocol.js';
import type { Task, UsageReport } from '../types.js';

const execFileAsync = promisify(execFile);
const modelSlugPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/;

export interface AgyModelListEntry {
  id: string;
  label: string;
}

export function parseAgyModelsOutput(stdout: string): AgyModelListEntry[] {
  const entries: AgyModelListEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\S+)(?:\t|\s{2,})(.+)$/.exec(line);
    if (!match) continue;
    const id = match[1]!;
    const label = match[2]!.trim();
    if (!modelSlugPattern.test(id) || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, label });
  }
  return entries;
}

export async function listAgyModels(command: string, env: NodeJS.ProcessEnv = process.env): Promise<AgyModelListEntry[]> {
  try {
    const { stdout } = await execFileAsync(command, ['models'], {
      env: cliEnvironment('antigravity', env),
      timeout: 8000,
      maxBuffer: 256 * 1024,
    });
    return parseAgyModelsOutput(stdout);
  } catch {
    return [];
  }
}

export function extractEffortSuffix(model: string, levels: readonly string[]): string | undefined {
  let suffix: string | undefined;
  for (const level of levels) {
    if (model.endsWith('-' + level) && level.length > (suffix?.length ?? 0)) suffix = level;
  }
  return suffix;
}

export function indexAgyModels(entries: AgyModelListEntry[], levels?: string[]) {
  const variants = new Map<string, string[]>();
  const fixed = new Map<string, string>();
  if (!levels) return { entries, levels, variants, fixed };
  for (const entry of entries) {
    const suffix = extractEffortSuffix(entry.id, levels);
    if (!suffix) continue;
    fixed.set(entry.id, suffix);
    const base = entry.id.slice(0, -(suffix.length + 1));
    const choices = variants.get(base) ?? [];
    choices.push(suffix);
    variants.set(base, choices);
  }
  // The CLI's option order is more useful than the order of rows in a model listing.
  for (const [base, choices] of variants) variants.set(base, levels.filter(level => choices.includes(level)));
  return { entries, levels, variants, fixed };
}

function nonEmpty(value: unknown): string | undefined {
  const text = string(value);
  return text && text.trim() ? text : undefined;
}

function agyUsage(value: unknown, metadata: Pick<UsageReport, 'source' | 'scope' | 'report_status' | 'input_basis'>): UsageReport | undefined {
  const raw = object(value);
  if (!raw) return;
  const tokens = {
    input_tokens: count(raw.input_tokens),
    output_tokens: count(raw.output_tokens),
    cache_read_input_tokens: count(raw.cache_read_tokens),
    reasoning_output_tokens: count(raw.thinking_tokens),
  };
  if (Object.values(tokens).every(item => item === undefined)) return;
  return { ...metadata, ...tokens };
}

// The CLI receives read grants in settings, but the model cannot infer their
// resolved paths or use shell-based discovery when commands are disabled.
export function readGuidance(task: Task) {
  if (!task.readPaths?.length) return '';
  const paths = task.readPaths.map(t => t.path + (t.directory ? '/' : ''));
  return ' Extra reads this turn: ' + JSON.stringify(paths) + '.' + (task.capabilities?.includes('shell') ? ''
    : ' Shell is off. Use known file paths. If a path is missing, ask for the exact path instead of guessing variants.');
}

export function agySettings(task: Task, capabilities: { capabilities: readonly string[] }) {
  const hasShell = capabilities.capabilities.includes('shell');
  const hasWebFetch = capabilities.capabilities.includes('web_fetch');
  if (hasShell && hasWebFetch) {
    throw new Error('antigravity cannot combine shell and web_fetch without widening sandboxed shell network access (read_url(*) applies to both).');
  }

  const deny = ['mcp(*)', 'execute_url(*)'];
  const allow = task.readPaths?.map(t => `read_file(${t.path})`) ?? [];
  if (task.access === 'read-only') deny.push('write_file(*)');
  if (!hasShell) deny.push('command(*)');
  if (hasWebFetch) allow.push('read_url(*)');
  else deny.push('read_url(*)');

  // Pin every headless mode/permission setting explicitly so v1.5.7+ auto mode never takes over.
  const nativeSettings: Record<string, unknown> = {
    agentMode: task.access === 'workspace-write' ? 'accept-edits' : '',
    toolPermission: hasShell ? 'proceed-in-sandbox' : 'request-review',
    enableTerminalSandbox: hasShell,
    allowNonWorkspaceAccess: false,
    artifactReviewPolicy: 'always-proceed',
    sharedServer: 'off',
    disableSlashCommands: true,
    notifications: false,
    permissions: {
      ...(allow.length ? { allow } : {}),
      deny,
    },
  };

  return nativeSettings;
}

export const invoke: Adapter['invoke'] = (task, command, input, env, capabilities) => {
  if (task.agyAcp) return { command, args: ['acp'], input, env };
  const nativeSettings = agySettings(task, capabilities);
  const args = ['--no-server'];
  if (task.nativeView) {
    nativeSettings.agentViewOnStart = false;
    nativeSettings.statusLine = {
      type: 'command', enabled: true, stack_with_default: true,
      command: '/usr/bin/nc -w 2 -U "$AI_COLLAB_STATUS_SOCKET"',
    };
  } else {
    args.push('--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands');
  }
  if (capabilities.capabilities.includes('shell')) args.push('--sandbox');
  if (task.model) args.push('--model', task.model);
  if (task.effort) args.push('--effort', task.effort);
  if (task.resumeSessionId) args.push('--conversation', task.resumeSessionId);
  args.push('--settings', JSON.stringify(nativeSettings));

  return {
    command,
    args,
    input: task.nativeView ? input : JSON.stringify({ event: 'user', message: { content: input } }) + '\n',
    ...(task.nativeView ? { toolsRecorded: false } : {}),
    env,
  };
};

export const parse: Adapter['parse'] = event => {
  const kind = string(event.event);
  if (kind === 'init') {
    const init = object(event.init);
    const sessionId = nonEmpty(event.conversation_id);
    const model = nonEmpty(init?.model);
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}),
      progress: 'Session started',
    };
  }
  if (kind === 'step_update') {
    const step = object(event.step_update);
    if (!step) return {};
    const sessionId = nonEmpty(step.conversation_id);
    const stepType = string(step.step_type);
    const answerDelta = stepType === 'agent_response' ? string(step.text_delta) : undefined;
    const toolInfo = object(step.tool_info);
    const toolName = nonEmpty(step.tool_name) ?? nonEmpty(toolInfo?.name);
    const progress = stepType === 'tool' ? (toolName ? `Running: ${toolName}` : 'Using tools') : undefined;
    const state = string(step.state)?.toUpperCase();
    const status = state === 'DONE' || state === 'COMPLETED' || state === 'SUCCESS' ? 'completed' as const
      : state === 'ERROR' || state === 'FAILED' || state === 'CANCELLED' ? 'failed' as const
      : state === 'RUNNING' || state === 'ACTIVE' ? 'running' as const : 'reported' as const;
    const report = agyUsage(step.usage, {
      source: 'antigravity.step_update.usage',
      scope: 'last_reported_step',
      report_status: 'interim',
      input_basis: 'excludes_cache',
    });
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(answerDelta ? { answerDelta } : {}),
      ...(progress ? { progress } : {}),
      ...(progress ? { tools: [{
        id: count(step.step_index) !== undefined ? String(step.step_index) : nonEmpty(toolInfo?.id),
        name: toolName, status, input: toolInfo?.parameters ?? toolInfo?.input, output: toolInfo?.output ?? toolInfo?.error,
      }] } : {}),
      ...(report ? { usageReports: [report] } : {}),
    };
  }
  if (kind === 'result') {
    const result = object(event.result);
    if (!result) return {};
    const status = string(result.status);
    const sessionId = nonEmpty(result.conversation_id);
    const response = string(result.response);
    const error = nonEmpty(result.error);
    const report = agyUsage(result.usage, {
      source: 'antigravity.result.usage',
      scope: 'session',
      report_status: 'final',
      input_basis: 'excludes_cache',
    });
    if (status === 'SUCCESS') {
      return {
        completed: true,
        ...(sessionId ? { sessionId } : {}),
        ...(response !== undefined ? { result: response } : {}),
        ...(report ? { usageReports: [report] } : {}),
      };
    }
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(response ? { result: response } : {}),
      error: error ?? (status ? `Antigravity ended with status ${status}` : 'Antigravity failed'),
      ...(report ? { usageReports: [report] } : {}),
    };
  }
  return {};
};
