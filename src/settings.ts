import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Settings } from './types.js';
import { providerIds, type Provider } from './platforms.js';
import { defaultModelPolicyPath } from './model-policy.js';

// Build-time choice. Source installs keep their existing project-local state.
declare const __PORTABLE__: boolean;
const portable = typeof __PORTABLE__ !== 'undefined' && __PORTABLE__;

const cliNames = { dsh: 'dsh', codex: 'codex', claude: 'claude', antigravity: 'agy' } satisfies Record<Provider, string>;
type Binaries = Record<`${Provider}Bin`, string>;
const variable = (provider: Provider) => 'AI_COLLAB_' + cliNames[provider].toUpperCase() + '_BIN';

// Configuration probes and worker execution must resolve the same CLI.
export function cliBinary(provider: Provider, env: NodeJS.ProcessEnv): string {
  if (!Object.hasOwn(cliNames, provider)) throw new Error('No CLI registered for ' + provider);
  return env[variable(provider)] ?? cliNames[provider];
}

export function workerBinaries(settings: Settings, only?: Provider): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const provider of only ? [only] : providerIds) {
    const binary = settings[`${provider}Bin`];
    if (binary !== undefined) env[variable(provider)] = binary;
  }
  return env;
}

export function settingsFromEnv(): Settings {
  const maxConcurrent = Number(process.env.AI_COLLAB_MAX_CONCURRENT ?? 2);
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8) {
    throw new Error('AI_COLLAB_MAX_CONCURRENT must be an integer from 1 to 8.');
  }
  const baseDir = resolve(process.env.AI_COLLAB_STATE_DIR ?? (portable
    ? join(homedir(), '.local', 'state', 'ai-collab-mcp')
    : fileURLToPath(new URL('../.state/', import.meta.url))));
  // The host chooses the namespace once. Workers get resolved paths, never the selector.
  const scope = process.env.AI_COLLAB_HISTORY_SCOPE;
  if (scope !== undefined && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(scope)) {
    throw new Error('Invalid AI_COLLAB_HISTORY_SCOPE. Use 1-48 lowercase letters, digits, _ or -, starting with a letter or digit.');
  }
  const scoped = (base: string) => scope ? join(base, '.scopes', 'scope-' + scope) : base;
  const stateDir = scoped(baseDir);
  const custom = process.env.AI_COLLAB_CONVERSATIONS_DIR;
  const conversationsDir = custom !== undefined ? scoped(resolve(custom))
    : scope || portable || process.env.AI_COLLAB_STATE_DIR ? join(stateDir, 'conversations') : fileURLToPath(new URL('../conversations/', import.meta.url));
  const inlineResultChars = Number(process.env.AI_COLLAB_INLINE_RESULT_CHARS ?? 8000);
  if (!Number.isSafeInteger(inlineResultChars) || inlineResultChars < 1) throw new Error('AI_COLLAB_INLINE_RESULT_CHARS must be a positive safe integer.');
  const binaries = {} as Binaries;
  for (const provider of providerIds) binaries[`${provider}Bin`] = cliBinary(provider, process.env);
  return {
    ...binaries,
    stateDir,
    inlineResultChars,
    conversationsDir,
    modelPolicyPath: process.env.AI_COLLAB_MODEL_POLICY_FILE ?? defaultModelPolicyPath(),
    viewDefaultsPath: process.env.AI_COLLAB_VIEW_DEFAULTS_FILE ?? join(homedir(), '.config', 'ai-collab-mcp', 'view-defaults.json'),
    maxConcurrent,
  };
}
