import { lstat, mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agySettings } from './antigravity.js';
import { object, string, usage } from './protocol.js';
import { reviewer, type Confirm } from './review.js';
import { readTargets, verifyTargets } from '../local-dialog.js';
import { ui } from '../locale.js';
import type { ControlDriver, ControlUpdate } from '../session-controls.js';
import { canPrompt, type Invocation, type Task } from '../types.js';

const empty = { event: {} };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rpc = (id: unknown, data: object) => JSON.stringify({ jsonrpc: '2.0', id, ...data }) + '\n';

// ACP lacks --settings. Keep its native database per conversation and replace
// the permission file before each launch. Never copy credentials or native DBs.
async function profile(task: Task, state: string) {
  if (!uuid.test(task.rootId) || !uuid.test(task.id) || task.nativeView || task.provider !== 'antigravity')
    throw Error('Invalid ACP session.');
  let dir = await realpath(state);
  for (const name of ['.agy-acp', task.rootId, 'cli']) {
    dir = join(dir, name);
    if (!task.resumeSessionId) await mkdir(dir, { mode: 0o700 }).catch(e => {
      if (name !== '.agy-acp' || e.code !== 'EEXIST') throw e;
    });
    if (!(await lstat(dir)).isDirectory()) throw Error('Expected a private ACP directory.');
  }
  const settings = agySettings(task, { capabilities: task.capabilities ?? [] });
  const tmp = join(dir, task.id + '.tmp');
  await writeFile(tmp, JSON.stringify({ ...settings, agentMode: '', enableTerminalSandbox: true }), { mode: 0o600, flag: 'wx' });
  await rename(tmp, join(dir,'settings.json'));
  return dirname(dir);
}

type Request = Record<string, unknown>;
function permission(task: Task, id: string | number, params: Request, review?: ReturnType<typeof reviewer>): ControlUpdate {
  const tool = object(params.toolCall);
  const input = object(tool?.rawInput ?? tool?.args);
  const options = Array.isArray(params.options) ? params.options.map(object) : [];
  const once = (kind: string) => {
    const matches = options.filter(o => o?.kind === kind);
    const value = matches.length === 1 && string(matches[0]?.optionId);
    return value && value.trim() && options.filter(o => o?.optionId === value).length === 1 ? value : undefined;
  };
  const yes = once('allow_once'), no = once('reject_once');
  const reply = (ok: boolean) => {
    const optionId = ok ? yes : no;
    return rpc(id, { result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
  };
  const reject = { event: {}, send: reply(false) };
  if (!review || !tool || !string(tool.toolCallId)?.trim() || !input || !yes ||
      (tool.args && !isDeepStrictEqual(tool.args, input))) return reject;
  // Auto may escalate a specific command to the client. Manual review only
  // grants sandboxed execution and cannot authorize an escape here.
  if (tool.name === 'run_command' && tool.kind === 'execute') {
    const command = string(input.CommandLine);
    if (task.approvalMode !== 'auto' || !task.capabilities?.includes('shell') ||
        !command?.trim() || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(command) ||
        (input.BypassSandbox !== undefined && typeof input.BypassSandbox !== 'boolean')) return reject;
    const caution = input.BypassSandbox
      ? ui('本次请求在沙箱外执行，可写入文件和联网。', 'This command requests execution outside the sandbox with file and network access.')
      : ui('原生自动审查请求确认。命令可能在沙箱外执行。', 'Native Auto requests confirmation. The command may run outside the sandbox.');
    // Display the actual arguments, never the model-generated summary as the command.
    const { CommandLine, toolSummary, BypassSandbox, WaitMsBeforeAsync, ...args } = input;
    return review.request(id, [ui('仅允许这一次命令', 'Allow this command once'), caution,
      JSON.stringify(CommandLine), ...(Object.keys(args).length ? [JSON.stringify(args)] : [])].join('\n'), reply);
  }
  const read = tool.name === 'read_file' && tool.kind === 'read';
  const edit = task.access === 'workspace-write' && (tool.name === 'write_file' || tool.name === 'edit_file') && tool.kind === 'edit';
  const path = string(input.Path);
  if ((!read && !edit) || !path || !isAbsolute(path) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return reject;
  let targets: Awaited<ReturnType<typeof readTargets>>;
  async function verifyEdit() {
    const rel = relative(task.cwd, path!);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || await realpath(dirname(path!)) !== dirname(path!))
      throw Error('Outside workspace.');
    const info = await lstat(path!).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Unexpected edit target.');
  }
  return review.request(id, async () => {
    if (read) {
      targets = await readTargets([path]);
      if (targets[0]?.path !== path || targets[0].directory) return '';
      return ui('仅读取此文件一次', 'Read this file once') + '\n' + path;
    }
    await verifyEdit();
    return ui('仅允许这一次工作区编辑', 'Allow this workspace edit once') + '\n' + tool.name + '\n' + JSON.stringify(input);
  }, reply, read ? () => verifyTargets(targets) : verifyEdit);
}

export async function createAcpDriver(task: Task, cli: Invocation, state: string, ask?: Confirm): Promise<ControlDriver> {
  const auto = task.approvalMode === 'auto';
  const dir = await profile(task, state);
  const review = canPrompt(task.approvalMode) ? reviewer(task, ask) : undefined;
  const mode = auto ? 'auto' : review || task.access === 'read-only' ? 'default' : 'accept-edits';
  const args = ['acp', '--sandbox', '--include-default-customizations=false', '--app-data-dir=cli', '--gemini-dir=' + dir];
  let sessionId: string | undefined;
  let selected: string | undefined;
  // Match each response to the sole outstanding request. The peer may
  // independently reuse the same ID for a session/request_permission.
  let stage = '';
  let sequence = 0;
  let answer = '';
  const send = (method: string, params: object) => {
    stage = method;
    return rpc(++sequence, { method, params });
  };
  const init = send('initialize', { protocolVersion: 1, clientCapabilities: {} });
  function fail(error: string): ControlUpdate {
    stage = 'done';
    review?.cancel();
    return { finish: true, event: { error } };
  }
  function matches(options: unknown) {
    if (!Array.isArray(options)) return false;
    const value = (key: string) => string(options.find(o => o?.id === key)?.currentValue);
    const model = value('model'), level = value('thought_level');
    return model && value('mode') === mode && (model === selected || model + '-' + level === selected)
      && (!task.effort || level === task.effort);
  }
  // The profile flags must own the settings location even with a global CLI override.
  const env = { ...cli.env };
  delete env.AGY_CONFIG_DIR;
  return {
    invocation: { ...cli, env, args, input: init }, keepInputOpen: true,
    close() { stage = 'done'; review?.cancel(); },
    handle(line): ControlUpdate {
      if (stage === 'done') return empty;
      let msg;
      try { msg = object(JSON.parse(line)); } catch { return empty; }
      if (!msg) return empty;
      const { id, method } = msg;
      const p = object(msg.params);
      if (method && (typeof id === 'number' || typeof id === 'string')) {
        if (method === 'session/request_permission' && p)
          return permission(task, id, p, stage === 'session/prompt' && p.sessionId === sessionId ? review : undefined);
        return { event: {}, send: rpc(id, { error: { code: -32601, message: 'Unsupported client request.' } }) };
      }
      if (method) {
        if (method !== 'session/update' || stage !== 'session/prompt' || !p || p.sessionId !== sessionId) return empty;
        const u = object(p.update);
        switch (u?.sessionUpdate) {
          case 'config_option_update':
            return matches(u.configOptions) ? empty : fail('ACP changed the active model or approval mode.');
          case 'agent_message_chunk': {
            const part = object(u.content);
            const text = part?.type === 'text' && string(part.text);
            if (!text) return empty;
            answer += text;
            return { event: { answerDelta: text, progress: 'Generating' } };
          }
          case 'tool_call':
          case 'tool_call_update': {
            const tool = string(u.toolCallId);
            if (!tool) return empty;
            const name = string(u.name);
            return { event: { progress: name, tools: [{ id: tool, name, input: u.rawInput ?? u.args,
              output: u.rawOutput ?? u.content, status: u.status === 'completed' || u.status === 'failed' ? u.status : 'running' }] } };
          }
          default: return empty;
        }
      }
      if (id !== sequence || stage === 'ready') return empty;
      const r = object(msg.result);
      if (!r || msg.error) return fail(string(object(msg.error)?.message) || 'Invalid ACP response.');
      if (stage === 'initialize') {
        if (r.protocolVersion !== 1 || (task.resumeSessionId && !object(object(r.agentCapabilities)?.sessionCapabilities)?.resume))
          return fail('Unsupported ACP protocol or resume capability.');
        return { event: {}, send: send(task.resumeSessionId ? 'session/resume' : 'session/new',
          { sessionId: task.resumeSessionId, cwd: task.cwd, mcpServers: [] }) };
      }
      if (stage === 'session/new' || stage === 'session/resume') {
        sessionId = string(r.sessionId);
        if (!sessionId || !uuid.test(sessionId)) return fail('Invalid ACP session ID.');
        if (task.resumeSessionId && sessionId !== task.resumeSessionId)
          return { finish: true, event: { sessionId, error: 'ACP session mismatch.' } };
        const models = object(r.models)?.availableModels;
        const modes = object(r.modes)?.availableModes;
        if (!task.model || !Array.isArray(models) || !Array.isArray(modes) || !modes.some(o => o?.id === mode))
          return fail('ACP did not offer the requested model or approval mode.');
        selected = task.model;
        if (task.effort && !selected.endsWith('-' + task.effort)) selected += '-' + task.effort;
        if (!models.some(o => o?.modelId === selected)) return fail('Requested model variant unavailable in ACP.');
        return { event: {}, send: send('session/set_model', { sessionId, modelId: selected }) };
      }
      if (stage === 'session/set_model') return { event: {}, send: send('session/set_config_option', { sessionId, configId: 'mode', value: mode }) };
      if (stage === 'session/set_config_option') {
        if (!matches(r.configOptions)) return fail('ACP did not confirm model, effort and approval mode.');
        stage = 'ready';
        return { event: { sessionId, model: selected, progress: 'Session started' },
          prepare: async () => stage === 'ready' ? send('session/prompt', { sessionId, prompt: [{ type: 'text', text: cli.input }] }) : '' };
      }
      if (stage !== 'session/prompt') return empty;
      review?.cancel();
      if (r.stopReason !== 'end_turn') return fail('ACP stopped: ' + String(r.stopReason));
      stage = 'done';
      const tokens = object(r.usage);
      const report = tokens && usage({ input_tokens: tokens.inputTokens, output_tokens: tokens.outputTokens,
        cache_read_input_tokens: tokens.cachedReadTokens, cache_write_input_tokens: tokens.cachedWriteTokens,
        reasoning_output_tokens: tokens.thoughtTokens },
        { source: 'agy.acp.usage', scope: 'turn_main_loop', report_status: 'final', input_basis: 'unknown' }, selected);
      return { finish: true, event: { completed: true, result: answer, ...(report ? { usageReports: [report] } : {}) } };
    },
  };
}
