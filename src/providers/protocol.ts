import type { Invocation, ProviderEvent, Task, UsageReport } from '../types.js';
import type { validateTaskCapabilities } from '../task-capabilities.js';

export interface Adapter {
  invoke(task: Task, command: string, input: string, env: NodeJS.ProcessEnv, capabilities: ReturnType<typeof validateTaskCapabilities>): Invocation;
  parse(event: Record<string, unknown>): ProviderEvent;
}

export function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function string(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
}

export function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function usage(value: unknown, metadata: Pick<UsageReport, 'source' | 'scope' | 'report_status' | 'input_basis'>,
  model?: string, camelCase = false): UsageReport | undefined {
  const raw = object(value);
  if (!raw) return;
  const tokens = {
    input_tokens: count(raw[camelCase ? 'inputTokens' : 'input_tokens']),
    output_tokens: count(raw[camelCase ? 'outputTokens' : 'output_tokens']),
    cache_read_input_tokens: count(raw[camelCase ? 'cacheReadInputTokens' : metadata.input_basis === 'includes_cache' ? 'cached_input_tokens' : 'cache_read_input_tokens']),
    cache_write_input_tokens: count(raw[camelCase ? 'cacheCreationInputTokens' : metadata.input_basis === 'includes_cache' ? 'cache_write_input_tokens' : 'cache_creation_input_tokens']),
    reasoning_output_tokens: count(raw.reasoning_output_tokens),
  };
  if (Object.values(tokens).every(value => value === undefined)) return;
  return { ...metadata, ...(model ? { model } : {}), ...tokens };
}
