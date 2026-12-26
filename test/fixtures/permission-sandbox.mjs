import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixturePolicy } from './model-policy.mjs';

// Close workers or the stdio client before calling cleanup().
export async function permissionSandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'approval fixture ')));
  const state = join(root, 'state'), records = join(root, 'history');
  const agent = resolve('test/fixtures/fake-provider.mjs');
  const cleanup = () => rm(root, { recursive:true, force:true });
  try {
    const path = await fixturePolicy(root);
    const args = { provider:'antigravity', model:'fixture-model', prompt:'ECHO_ARGS_FIXTURE', cwd:root, inherit_model_config:false };
    return { root, state, path, args, cleanup,
      settings: { stateDir:state, conversationsDir:records, modelPolicyPath:path, maxConcurrent:2,
        antigravityBin:agent, claudeBin:agent, codexBin:agent },
      env: { HOME:root, AI_COLLAB_STATE_DIR:state, AI_COLLAB_CONVERSATIONS_DIR:records, AI_COLLAB_MODEL_POLICY_FILE:path,
        AI_COLLAB_AGY_BIN:agent, AI_COLLAB_CLAUDE_BIN:agent, AI_COLLAB_CODEX_BIN:agent, AI_COLLAB_LOCALE:'en' },
    };
  } catch (e) { await cleanup(); throw e; }
}
