#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
if (args.includes('app-server')) { await import('./fake-app-server.mjs'); process.exit(0); }
const provider = args.includes('--print') ? 'claude' : 'codex';
const input = readFileSync(0, 'utf8');
const emit = data => process.stdout.write(JSON.stringify(data) + '\n');
if (input.includes('FAIL_FIXTURE')) { process.stderr.write('Synthetic CLI failure'); process.exit(7); }
if (input.includes('MALFORMED_FIXTURE')) { process.stdout.write('not-json\n'); process.exit(0); }
if (input.includes('EMPTY_FIXTURE')) process.exit(0);
if (input.includes('MANY_EVENTS_FIXTURE')) {
  const chunk = JSON.stringify({ type: 'tool.progress', text: 'x'.repeat(64 * 1024) }) + '\n';
  for (let i = 0; i < 144; i++) await new Promise(resolve => process.stdout.write(chunk, resolve));
}
if (input.includes('OVERSIZED_FIXTURE')) {
  await new Promise(resolve => process.stdout.write('x'.repeat(9 * 1024 * 1024), resolve));
  process.exit(0);
}
if (input.includes('JSON_NOISE_FIXTURE')) {
  emit(null);
  if (provider === 'claude') emit({ type: 'assistant', message: { content: [null] } });
}
const resume = provider === 'claude' ? args[args.indexOf('--resume') + 1] : args[args.indexOf('resume') + 1];
const session = input.includes('CHANGED_SESSION_FIXTURE') ? '22222222-2222-4222-8222-222222222222'
  : input.includes('MISSING_SESSION_FIXTURE') ? undefined
  : (args.includes('--resume') || args.includes('resume')) ? resume : '11111111-1111-4111-8111-111111111111';
if (provider === 'codex') emit({ type: 'thread.started', thread_id: session });
else emit({ type: 'system', subtype: 'init', session_id: session, model: args.includes('--model') ? args[args.indexOf('--model') + 1] : 'fixture-model' });
if (input.includes('INCOMPLETE_TURN_FIXTURE')) {
  emit(provider === 'codex' ? { type: 'item.completed', item: { type: 'agent_message', text: 'Incomplete answer' } }
    : { type: 'assistant', message: { content: [{ type: 'text', text: 'Incomplete answer' }] } });
  process.exit(0);
}
if (input.startsWith('/compact') && !input.includes('NO_BOUNDARY_FIXTURE')) {
  emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: input.includes('AUTO_BOUNDARY_FIXTURE') ? 'auto' : 'manual', pre_tokens: 1234 } });
}
const resumed = args.includes('--resume') || args.includes('resume');
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 40, cache_creation_input_tokens: 20 };
if (provider === 'claude' && input.includes('PARTIAL_USAGE_HANG_FIXTURE')) {
  emit({ type: 'assistant', message: { id: 'partial-1', model: 'fixture-model', content: [], usage } });
}
const task = input.slice(input.indexOf('\n\n') + 2).split('\n\nReference material:\n')[0].trim();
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
    } else emit({ type: 'result', subtype: 'success', is_error: false, result, session_id: session, usage,
      modelUsage: { 'fixture-model': { inputTokens: resumed ? 30 : 20, outputTokens: resumed ? 15 : 10, cacheReadInputTokens: resumed ? 80 : 40, cacheCreationInputTokens: 20 } } });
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
