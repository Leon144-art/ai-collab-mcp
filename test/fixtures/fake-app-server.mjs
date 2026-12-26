import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
import { fakeTurn } from './fake-app-turn.mjs';
let session, chat;
const behavior = existsSync('control-behavior') ? readFileSync('control-behavior', 'utf8') : '';
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === 'init') chat = fakeTurn(emit, behavior);
  if (chat) { chat(request); continue; }
  appendFileSync('control-trace.jsonl', JSON.stringify(request) + '\n');
  if (request.method === 'initialize') emit({ id: request.id, result: {} });
  if (request.method === 'thread/resume') {
    session = request.params.threadId;
    emit({ id: request.id, result: { thread: { id: session }, model: behavior === 'wrong-model' ? 'unapproved-model' : request.params.model } });
  }
  if (request.method === 'thread/compact/start') {
    emit({ id: request.id, result: {} });
    if (behavior === 'hang') continue;
    if (behavior !== 'no-boundary') emit({ method: 'item/completed', params: { threadId: session, turnId: 'compact-turn', item: { id: 'compact-item', type: 'contextCompaction' } } });
    emit({ method: 'turn/completed', params: { threadId: session, turn: { id: behavior === 'wrong-turn' ? 'other' : 'compact-turn', status: 'completed' } } });
  }
}
