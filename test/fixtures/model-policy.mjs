import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Each suite has a temporary policy and fake executables; never enable the user's policy.
export async function fixturePolicy(root) {
  const path = join(root, 'model-policy.json');
  await writeFile(path, JSON.stringify({ version: 1, enabled: true, models: {
    codex: { 'fixture-model': true },
    claude: { 'fixture-model': true, 'claude-opus-5-5': true },
    antigravity: { 'fixture-model': true, 'gemini-4-hydrogen-low': true },
  } }), { mode: 0o600 });
  return path;
}
