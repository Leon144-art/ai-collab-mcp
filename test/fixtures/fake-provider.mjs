#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === '--help') {
  process.stderr.write('  --effort  Reasoning effort (low|medium|high|new-level)\n');
  process.exit(0);
}
if (args[0] === 'acp') { await import('./fake-acp.mjs'); process.exit(0); }
if (args.includes('app-server')) { await import('./fake-app-server.mjs'); process.exit(0); }
if (args[0] === 'models') {
  process.stdout.write('fixture-model\tFixture Model\ngemini-4-hydrogen-low\tGemini Hydrogen (Low)\ngemini-4-neon-high\tGemini Neon (High)\n');
  process.exit(0);
}
if (args.includes('--no-server') && !args.includes('--input-format') && process.env.AI_COLLAB_STATUS_SOCKET) {
  await import('./fake-terminal.mjs');
  process.exit(0);
}
const provider = args.includes('--print') ? 'claude' : args.includes('--input-format') ? 'antigravity' : 'codex';
let input;
if (provider === 'claude' && args.includes('--input-format')) {
  // Interactive Claude keeps stdin open for permission decisions after the prompt.
  const { createInterface } = await import('node:readline');
  for await (const line of createInterface({ input:process.stdin })) {
    input = JSON.parse(line).message.content;
    break;
  }
} else input = readFileSync(0, 'utf8');
if (provider === 'antigravity') {
  try {
    const parsed = JSON.parse(input.trim());
    input = typeof parsed?.message?.content === 'string' ? parsed.message.content : '';
  } catch {
    process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'Invalid stream-json input' } }) + '\n');
    process.exit(1);
  }
}
const emit = data => process.stdout.write(JSON.stringify(data) + '\n');
if (input.includes('SCOPED_ENV_FIXTURE')) {
  if (process.env.AIC_CUSTOM_LOGIN !== 'on' || !process.env.CODEX_HOME ||
      ['AI_COLLAB_MODEL_POLICY_FILE','AI_COLLAB_CODEX_ENV_PASS','AI_COLLAB_STATE_DIR','AIC_UNRELATED','AGY_CONFIG_DIR','CLAUDE_CONFIG_DIR'].some(k => k in process.env)) {
    throw new Error('Incorrect CLI environment');
  }
}
if (input.includes('DIAGNOSTIC_FIXTURE')) {
  const text = 'HTTP 401\nANTHROPIC_AUTH_TOKEN=DO_NOT_COPY';
  if (provider === 'claude') emit({type:'result',is_error:true,result:text});
  else { process.stderr.write(text.slice(0,20)); process.stderr.write(text.slice(20)); }
  process.exit(7);
}
if (input.includes('FAIL_FIXTURE')) { process.stderr.write('Synthetic CLI failure'); process.exit(7); }
if (input.includes('ERROR_RESULT_FIXTURE') && provider === 'antigravity') {
  emit({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'Synthetic agy error', usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 } } });
  process.exit(1);
}
if (input.includes('MALFORMED_FIXTURE')) { process.stdout.write('not-json\n'); process.exit(0); }
if (input.includes('EMPTY_FIXTURE')) process.exit(0);
if (input.includes('MANY_EVENTS_FIXTURE')) {
  const chunk = JSON.stringify(provider === 'antigravity'
    ? { event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file', text: 'x'.repeat(64 * 1024) } }
    : { type: 'tool.progress', text: 'x'.repeat(64 * 1024) }) + '\n';
  for (let i = 0; i < 144; i++) await new Promise(resolve => process.stdout.write(chunk, resolve));
}
if (input.includes('OVERSIZED_FIXTURE')) {
  await new Promise(resolve => process.stdout.write('x'.repeat(9 * 1024 * 1024), resolve));
  process.exit(0);
}
if (input.includes('JSON_NOISE_FIXTURE')) {
  emit(null);
  if (provider === 'claude') emit({ type: 'assistant', message: { content: [null] } });
  if (provider === 'antigravity') emit({ event: 'step_update', step_update: null });
}
const resume = provider === 'claude' ? args[args.indexOf('--resume') + 1]
  : provider === 'antigravity' ? args[args.indexOf('--conversation') + 1]
  : args[args.indexOf('resume') + 1];
const resumed = args.includes('--resume') || args.includes('resume') || args.includes('--conversation');
const session = input.includes('CHANGED_SESSION_FIXTURE') ? '22222222-2222-4222-8222-222222222222'
  : input.includes('MISSING_SESSION_FIXTURE') ? undefined
  : resumed ? resume : '11111111-1111-4111-8111-111111111111';
const selectedModel = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'fixture-model';
if (provider === 'codex') emit({ type: 'thread.started', thread_id: session });
else if (provider === 'claude') emit({ type: 'system', subtype: 'init', session_id: session, model: selectedModel });
else emit({ event: 'init', conversation_id: session ?? '', init: { model: selectedModel, cwd: process.cwd(), tools: ['view_file', 'write_to_file', 'run_command'], permission_mode: 'request-review' } });
if (provider === 'antigravity' && input.includes('INLINE_STREAM_FIXTURE')) {
  emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'Partial',state:'ACTIVE'}});
  await new Promise(resolve=>setTimeout(resolve,1000));
}
if (input.includes('INCOMPLETE_TURN_FIXTURE')) {
  emit(provider === 'codex' ? { type: 'item.completed', item: { type: 'agent_message', text: 'Incomplete answer' } }
    : provider === 'claude' ? { type: 'assistant', message: { content: [{ type: 'text', text: 'Incomplete answer' }] } }
    : { event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Incomplete answer' } });
  process.exit(0);
}
if (input.startsWith('/compact') && !input.includes('NO_BOUNDARY_FIXTURE')) {
  emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: input.includes('AUTO_BOUNDARY_FIXTURE') ? 'auto' : 'manual', pre_tokens: 1234 } });
}
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 40, cache_creation_input_tokens: 20 };
if (provider === 'claude' && input.includes('PARTIAL_USAGE_HANG_FIXTURE')) {
  emit({ type: 'assistant', message: { id: 'partial-1', model: 'fixture-model', content: [], usage } });
}
if (provider === 'antigravity' && input.includes('PARTIAL_USAGE_HANG_FIXTURE')) {
  emit({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 12, output_tokens: 4, thinking_tokens: 3, cache_read_tokens: 40, total_tokens: 16 } } });
}
const task = input.split('\n\nDo the requested task only;')[0].replace(/^【[^\n]*】\n/, '').trim();
const result = task?.includes('ECHO_ARGS_FIXTURE') ? JSON.stringify({ args, effortEnvironment: process.env.CLAUDE_CODE_EFFORT_LEVEL })
  : task?.includes('ECHO_INPUT_FIXTURE') ? input
  : task?.includes('BIG_BODY_FIXTURE') ? 'x'.repeat(100_000)
  : task?.includes('LONG_FIXTURE') ? 'x'.repeat(30_000) : `fixture:${task}`;
if (input.includes('CHILD_MARKER_FIXTURE')) writeFileSync('child-marker.txt', process.env.AI_COLLAB_CHILD ?? '');
if (input.includes('POLICY_PID_FIXTURE')) writeFileSync('policy-provider.pid', String(process.pid));
if (input.includes('HANG_FIXTURE')) {
  if (input.includes('DESCENDANT_FIXTURE')) {
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'inherit' });
    writeFileSync('descendant.pid', String(child.pid));
  }
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
} else {
  const respond = () => {
    if (provider === 'codex') {
      emit({ type: 'item.completed', item: { type: 'agent_message', text: result } });
      emit({ type: 'turn.completed', usage: { input_tokens: resumed ? 250 : 100, output_tokens: resumed ? 30 : 10, cached_input_tokens: 60 } });
    } else if (provider === 'claude') {
      emit({ type: 'result', subtype: 'success', is_error: false, result, session_id: session, usage,
        modelUsage: { 'fixture-model': { inputTokens: resumed ? 30 : 20, outputTokens: resumed ? 15 : 10, cacheReadInputTokens: resumed ? 80 : 40, cacheCreationInputTokens: 20 } } });
    } else {
      emit({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/tmp/sample.txt', StartLine: 1, EndLine: 5 }, output: '5 lines, 40 bytes' } } });
      emit({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: result.slice(0, 5) } });
      emit({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: result.slice(5), usage: { input_tokens: 120, output_tokens: 15, thinking_tokens: 10, cache_read_tokens: 40, total_tokens: 135 } } });
      emit({ event: 'result', result: { conversation_id: session ?? '', status: 'SUCCESS', response: result, duration_seconds: 0.1, num_turns: resumed ? 2 : 1,
        usage: { input_tokens: resumed ? 240 : 120, output_tokens: resumed ? 35 : 15, thinking_tokens: resumed ? 20 : 10, cache_read_tokens: resumed ? 80 : 40, total_tokens: resumed ? 275 : 135 } } });
    }
  };
  if (input.includes('CONTROLLED_EXIT_FIXTURE')) {
    writeFileSync('provider.pid', String(process.pid));
    const timer = setInterval(() => {
      if (existsSync('exit-provider')) { clearInterval(timer); respond(); }
    }, 10);
  } else {
    setTimeout(respond, input.includes('DELAY_FIXTURE') ? 600 : 10);
  }
}
