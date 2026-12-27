import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { providerIds, type Provider } from './platforms.js';
import type { Task } from './types.js';
import { hasBaselineShell, reviewsOutsideSandbox } from './task-capabilities.js';

const operations = ['workspace_write', 'shell', 'web_tools', 'native_context'] as const;
type Limits = Partial<Record<typeof operations[number], boolean>>;
type ByProvider<T> = Partial<Record<Provider, T>>;
type Execution = Pick<Task, 'access' | 'contextMode' | 'capabilities' | 'approvalMode'>;

interface Policy {
  approval_defaults?: Partial<Record<'claude'|'codex'|'antigravity', 'review'|'deny'>>;
  limits?: { global?: Limits; providers?: ByProvider<Limits>; models?: ByProvider<Record<string, Limits>> };
  version: 1;
  enabled: boolean;
  models: Partial<Record<Provider, Record<string, boolean>>>;
}

export const defaultModelPolicyPath = () => join(homedir(), '.config', 'ai-collab-mcp', 'model-policy.json');
const aliases = new Set(['opus', 'opusplan', 'sonnet', 'haiku', 'fable', 'default', 'auto', 'best']);
const modelId = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(value) && !aliases.has(value);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function validLimits(value: unknown): boolean {
  return object(value) && Object.entries(value).every(([k, v]) =>
    (operations as readonly string[]).includes(k) && typeof v === 'boolean');
}

function validateLimits(value: unknown) {
  if (!object(value)) throw new Error('Invalid limits');
  for (const [level, rules] of Object.entries(value)) {
    if (level === 'global' && validLimits(rules)) continue;
    if ((level !== 'providers' && level !== 'models') || !object(rules)) throw new Error('Invalid limits');
    for (const [provider, entries] of Object.entries(rules)) {
      if (!(providerIds as readonly string[]).includes(provider) ||
          (level === 'providers' ? !validLimits(entries) : !object(entries) ||
            !Object.entries(entries).every(([model, limits]) => modelId(model) && validLimits(limits)))) {
        throw new Error('Invalid provider or model limits');
      }
    }
  }
}

// A narrower scope cannot undo a denial. No extra policy read or saved grant.
export function limitsFor(policy: Policy, provider: Provider, model?: string): Limits | undefined {
  const limits = policy.limits;
  if (!limits) return;
  const local = model ? limits.models?.[provider]?.[model] : undefined;
  const result: Limits = {};
  for (const key of operations) {
    if (limits.global?.[key] === false || limits.providers?.[provider]?.[key] === false || local?.[key] === false) {
      result[key] = false;
    }
  }
  return result;
}

export function allowedModels(policy: Policy, provider: Provider) {
  const models = policy.enabled && policy.models[provider];
  return models ? Object.keys(models).filter(id => models[id]) : [];
}

function parse(value: unknown): Policy {
  if (!object(value) || value.version !== 1 || typeof value.enabled !== 'boolean' || !object(value.models)
    || Object.keys(value).some(key => !['version', 'enabled', 'models', 'limits', 'approval_defaults'].includes(key))) throw new Error('Invalid policy');
  for (const [provider, models] of Object.entries(value.models)) {
    if (!(providerIds as readonly string[]).includes(provider) || !object(models)
      || Object.entries(models).some(([id, enabled]) => !modelId(id) || typeof enabled !== 'boolean')) throw new Error('Invalid policy');
  }
  if (value.approval_defaults !== undefined && (!object(value.approval_defaults)
    || Object.entries(value.approval_defaults).some(([p, m]) => !['claude','codex','antigravity'].includes(p) || (m !== 'review' && m !== 'deny'))))
    throw Error('Invalid approval defaults');
  if (value.limits !== undefined) validateLimits(value.limits);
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

  check(policy: Policy, provider: Provider, model?: string, task?: Execution): void {
    const reason = !policy.enabled ? 'collaboration is disabled'
      : !model || !modelId(model) ? 'an explicit resolved model ID is required'
      : !Object.hasOwn(policy.models, provider) || !Object.hasOwn(policy.models[provider]!, model) || policy.models[provider]![model] !== true
        ? `${provider}/${model} is disabled or not explicitly allowed` : undefined;
    if (reason) throw new Error(`Model access denied: ${reason}. Only the user may edit ${this.path}; do not change the policy or choose another model to bypass this refusal.`);
    if (!task || !policy.limits) return;
    const limits = limitsFor(policy, provider, model)!;
    const delegated = reviewsOutsideSandbox(provider, task.approvalMode, task.capabilities);
    const denied = limits.workspace_write === false && (task.access === 'workspace-write' || delegated) ? 'workspace_write'
      : limits.native_context === false && task.contextMode === 'native' ? 'native_context'
      : limits.shell === false && (hasBaselineShell(provider) || task.capabilities?.includes('shell')) ? 'shell'
      : limits.web_tools === false && (delegated ||
          task.capabilities?.some(c => c === 'web_search' || c === 'web_fetch')) ? 'web_tools' : null;
    if (denied) throw new Error(`Permission denied by user policy: ${provider}/${model} cannot use ${denied}.`);
  }

  async assertAllowed(provider: Provider, model?: string, task?: Execution): Promise<Policy> {
    const policy = await this.read();
    this.check(policy, provider, model, task);
    return policy;
  }

  async describe() {
    try { return { path: this.path, valid: true, ...await this.read(), enforcement: 'mcp_server', editable_via_mcp: false } as const; }
    catch (error) { return { path: this.path, valid: false, enabled: false, error: (error as Error).message, enforcement: 'mcp_server', editable_via_mcp: false } as const; }
  }
}
