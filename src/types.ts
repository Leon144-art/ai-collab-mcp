export type { Provider } from './platforms.js';
import type { Provider } from './platforms.js';
import type { ModelSnapshot } from './model-config.js';
import type { TaskCapability } from './task-capabilities.js';
export const modelEnvironmentKeys = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_EFFORT_LEVEL'] as const;
export type Access = 'read-only' | 'workspace-write';
export type SessionPolicy = 'resumable' | 'single-use';
export type Status = 'starting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
export const active = (status: Status) => status === 'starting' || status === 'running';

export interface Task {
  id: string;
  provider: Provider;
  cwd: string;
  prompt: string;
  context?: string;
  capabilities?: TaskCapability[];
  shellNetworkDomains?: string[];
  operation?: 'compact';
  controlOptions?: Record<string, unknown>;
  compaction?: { trigger: 'manual' | 'auto'; pre_tokens?: number };
  model?: string;
  effort?: string;
  verbosity?: 'low' | 'medium' | 'high';
  reasoningSummary?: 'auto' | 'concise' | 'detailed' | 'none';
  autoCompactTokens?: number;
  requestedModel?: string;
  modelConfigResolved?: boolean;
  modelConfigSources?: Record<string, string>;
  modelSnapshot?: ModelSnapshot;
  reportedModel?: string;
  access: Access;
  contextMode: 'clean' | 'native';
  sessionPolicy?: SessionPolicy;
  requireVerifiedReadBoundary?: boolean;
  timeoutSeconds: number;
  round: number;
  rootId: string;
  parentId?: string;
  continuedBy?: string;
  resumeSessionId?: string;
  sessionId?: string;
  continuationError?: 'session_mismatch' | 'launch_failed';
  status: Status;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  workerPid?: number;
  progress?: string;
  result?: string;
  error?: string;
  exitCode?: number | null;
  usageReports?: UsageReport[];
  executionMs?: number;
  firstEventMs?: number;
}

// Counts retain the CLI's scope and input convention; these are not subscription charges.
export interface UsageReport {
  source: string;
  scope: 'session' | 'turn_main_loop' | 'last_reported_step';
  report_status: 'interim' | 'final';
  input_basis: 'includes_cache' | 'excludes_cache';
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_write_input_tokens?: number;
  reasoning_output_tokens?: number;
}

export type Settings = Record<`${Provider}Bin`, string> & {
  stateDir: string;
  inlineResultChars?: number;
  conversationsDir?: string;
  modelPolicyPath?: string;
  maxConcurrent: number;
};

export interface ProviderEvent {
  completed?: true;
  compaction?: Task['compaction'];
  model?: string;
  sessionId?: string;
  progress?: string;
  result?: string;
  error?: string;
  usageReports?: UsageReport[];
}

export interface Invocation {
  command: string;
  args: string[];
  input: string;
  env: NodeJS.ProcessEnv;
}
