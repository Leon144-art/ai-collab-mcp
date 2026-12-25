import { appendFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const model = args[args.indexOf('--model') + 1];
const resumed = args.includes('--conversation') && args[args.indexOf('--conversation') + 1];
const id = resumed || randomUUID();
const folder = join(process.env.AGY_CONFIG_DIR, 'brain', id, '.system_generated/logs');
const transcript_path = join(folder, 'transcript.jsonl');
const status = async (state, conversation_id = id, extra = {}) => {
  const client = createConnection(process.env.AI_COLLAB_STATUS_SOCKET);
  client.resume();
  client.write(JSON.stringify({ email: 'private@example.test', model: { id: 'Display Model' },
    agent_state: state, conversation_id, transcript_path, ...extra }));
  await once(client, 'close');
};
assert.ok(process.stdin.isTTY && process.stdout.isTTY);
assert.equal(process.env.AI_COLLAB_CHILD, '1');
assert.equal(process.env.AI_COLLAB_STATE_DIR, undefined);
assert.equal(process.env.AI_COLLAB_MODEL_POLICY_FILE, undefined);
assert.ok(args.includes('--no-server') && !args.includes('--input-format'));
process.stdin.setRawMode(true);
if (existsSync('needs-trust')) {
  process.stdout.write('Accessing workspace: ' + process.cwd() + '\nDo you trust the contents of this project?\n> Yes, I trust this folder\n');
  await once(process.stdin, 'data');
  throw new Error('Unexpected trust confirmation');
}
await mkdir(folder, { recursive: true });
await status('idle', resumed || '');
let text = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) {
  text += chunk;
  if (!text.endsWith('\r')) continue;
  assert.ok(text.startsWith('\x1b[200~') && text.endsWith('\x1b[201~\r'));
  const question = text.slice(6, -7);
  assert.ok(!args.some(arg => arg.includes(question)));
  await status('working');
  process.stdout.write('accepted=' + process.pid + '\n');
  if (question.includes('HOLD')) continue;
  if (question.includes('APPROVE')) { await status('reviewing', id, { tool_confirmation_pending: true }); continue; }
  const response = '答复 ' + question.split('\n')[0];
  const records = [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: '<USER_REQUEST>\n' + question + '\n</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: response, model, thinking: 'not for export' },
  ];
  await appendFile(transcript_path, records.map(row => JSON.stringify(row) + '\n').join(''));
  process.stdout.write(response + '\n');
  await status('idle');
}
