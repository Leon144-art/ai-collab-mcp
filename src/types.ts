export type { Provider } from './platforms.js';
import type { Provider } from './platforms.js';
import type { ModelSnapshot } from './model-config.js';
import type { TaskCapability } from './task-capabilities.js';
export const modelEnvironmentKeys = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_EFFORT_LEVEL'] as const;
export type ApprovalMode = 'review' | 'auto' | 'deny';
// Codex routes Auto decisions to its own reviewer and never waits for the card.
export const canPrompt = (mode?: ApprovalMode, provider?: Provider) =>
  mode === 'review' || (mode === 'auto' && provider !== 'codex');
export type Access = 'read-only' | 'workspace-write';
export type SessionPolicy = 'resumable' | 'single-use';
export const inlineIdleMs = 35_000;
export type TaskView = boolean | 'native' | 'inline';
export type Status = 'starting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
export const active = (status: Status) => status === 'starting' || status === 'running';

export interface Task {
  source?: 'initiator' | 'user' | 'card';
  inlineView?: true;
  preview?: string;
  previewLength?: number;
  privateTurn?: true;
  sharedAgain?: true;
  notice?: string;
  noticeFromCard?: true;
  noticeId?: string;
  includesCardNotice?: true;
  includesNotice?: true;
  id: string;
  provider: Provider;
  cwd: string;
  prompt: string;
  context?: string;
  storedMaterial?: true;
  capabilities?: TaskCapability[];
  shellNetworkDomains?: string[];
  readPaths?: { path: string; directory: boolean }[];
  approvalMode?: ApprovalMode;
  // Restore the prior baseline without walking history after a one-turn change.
  resumePermissions?: { access?: Access; approvalMode?: ApprovalMode; capabilities: TaskCapability[]; shellNetworkDomains: string[] };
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
  sessionName?: string;
  initiatorModel?: string;
  appServer?: true;
  // An isolated ACP session stays on ACP even when prompts are disabled for a turn.
  agyAcp?: true;
  sidebar?: { title?: string; grouped?: boolean; warning?: string };
  // Private per-worker endpoint. Never expose this key in a view or tool response.
  steerKey?: string;
  interjections?: { source: 'user' | 'card'; prompt: string; at: string }[];
  nativeView?: true;
  captureDetails?: boolean;
  trace?: RequestTrace;
  requireVerifiedReadBoundary?: boolean;
  timeoutSeconds: number;
  round: number;
  rootId: string;
  parentId?: string;
  continuedBy?: string;
  resumeSessionId?: string;
  excludedSessionId?: string;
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
  input_basis: 'includes_cache' | 'excludes_cache' | 'unknown';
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
  viewDefaultsPath?: string;
  maxConcurrent: number;
};

export interface ProviderEvent {
  answerDelta?: string;
  tools?: ToolUpdate[];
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
  envelope?: PromptEnvelope;
  toolsRecorded?: boolean;
}

// Keep the exact bridge framing alongside the existing prompt and context, without duplicating them.
export interface PromptEnvelope {
  injection?: string;
  heading?: string;
  referenceLabel?: string;
  before?: boolean;
}

export interface ToolUpdate {
  id?: string;
  name?: string;
  status: 'running' | 'completed' | 'failed' | 'reported';
  input?: unknown;
  output?: unknown;
}

export interface ToolRecord extends ToolUpdate {
  issue?: 'missing' | 'directory' | 'denied';
  id: string;
  name: string;
  input?: string;
  output?: string;
  atMs: number;
  finishedMs?: number;
  spans?: Partial<Record<'input' | 'output', [number, number]>>;
  truncated?: boolean;
}

export interface RequestTrace extends PromptEnvelope {
  source: 'captured' | 'verified';
  input?: string;
  command?: string;
  args?: string[];
  toolsRecorded?: boolean;
  tools?: ToolRecord[];
  omitted?: number;
}
