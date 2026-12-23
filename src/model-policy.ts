import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { providerIds, type Provider } from './platforms.js';

interface Policy {
  version: 1;
  enabled: boolean;
  models: Partial<Record<Provider, Record<string, boolean>>>;
}

export const defaultModelPolicyPath = () => join(homedir(), '.config', 'ai-collab-mcp', 'model-policy.json');
const aliases = new Set(['opus', 'opusplan', 'sonnet', 'haiku', 'fable', 'default', 'auto', 'best']);
const modelId = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(value) && !aliases.has(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function parse(value: unknown): Policy {
  if (!object(value) || value.version !== 1 || typeof value.enabled !== 'boolean' || !object(value.models)
    || Object.keys(value).some(key => !['version', 'enabled', 'models'].includes(key))) throw new Error('Invalid policy');
  for (const [provider, models] of Object.entries(value.models)) {
    if (!(providerIds as readonly string[]).includes(provider) || !object(models)
      || Object.entries(models).some(([id, enabled]) => !modelId(id) || typeof enabled !== 'boolean')) throw new Error('Invalid policy');
  }
  return value as unknown as Policy;
}

// Read-only by design: no method, MCP argument or task field can write or enable this policy.
export class ModelPolicy {
  readonly path: string;
  constructor(path = defaultModelPolicyPath()) {
    if (!isAbsolute(path)) throw new Error('AI_COLLAB_MODEL_POLICY_FILE must be an absolute path.');
    this.path = path;
  }

  async read(): Promise<Policy> {
    let file;
    try {
      file = await open(this.path, 'r');
      // Bound allocation and reads even if the file grows between opening and reading.
      const buffer = Buffer.alloc(64 * 1024 + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size === buffer.length) throw new Error('Policy too large');
      return parse(JSON.parse(buffer.subarray(0, size).toString('utf8')));
    } catch {
      throw new Error(`Model access denied: policy is missing, unreadable or invalid (${this.path}). Only the user may edit this file; do not create, repair or enable it automatically.`);
    } finally { await file?.close(); }
  }

  check(policy: Policy, provider: Provider, model?: string): void {
    const reason = !policy.enabled ? 'collaboration is disabled'
      : !model || !modelId(model) ? 'an explicit resolved model ID is required'
      : !Object.hasOwn(policy.models, provider) || !Object.hasOwn(policy.models[provider]!, model) || policy.models[provider]![model] !== true
        ? `${provider}/${model} is disabled or not explicitly allowed` : undefined;
    if (reason) throw new Error(`Model access denied: ${reason}. Only the user may edit ${this.path}; do not change the policy or choose another model to bypass this refusal.`);
  }

  async assertAllowed(provider: Provider, model?: string): Promise<Policy> {
    const policy = await this.read();
    this.check(policy, provider, model);
    return policy;
  }

  async describe() {
    try { return { path: this.path, valid: true, ...await this.read(), enforcement: 'mcp_server', editable_via_mcp: false } as const; }
    catch (error) { return { path: this.path, valid: false, enabled: false, error: (error as Error).message, enforcement: 'mcp_server', editable_via_mcp: false } as const; }
  }
}
