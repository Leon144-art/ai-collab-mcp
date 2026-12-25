import type { Invocation, PromptEnvelope, RequestTrace, Task, ToolRecord, ToolUpdate } from './types.js';

export function messageText(task: Pick<Task, 'prompt' | 'context'>, frame: PromptEnvelope): string {
  const prompt = frame.heading ? frame.heading + '\n' + task.prompt : task.prompt;
  const parts = frame.before ? [frame.injection, prompt] : [prompt, frame.injection];
  if (task.context) parts.push((frame.referenceLabel ?? '') + task.context);
  return parts.filter(Boolean).join('\n\n');
}

// Keep only public tool events. Opaque provider messages, environment and reasoning never enter the log.
const sensitive = /^(?:authorization|cookie|set-cookie|password|passphrase|token|(?:access|refresh|id)[_-]?token|api[_-]?key|secret|private[_-]?key|env|thinking|reasoning|signature)$/i;
const hidden = '[已隐藏]';
function display(value: unknown, max: number): { text?: string; truncated: boolean } {
  if (value == null) return { truncated: false };
  if (max <= 0) return { truncated: true };
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value, (key, part) => {
      if (sensitive.test(key) || part?.type === 'thinking' || part?.type === 'redacted_thinking') return hidden;
      if (part?.type === 'image' || part?.type === 'image_url' || part?.type === 'audio') return '[媒体]';
      return part;
    }, 2);
  } catch { return { truncated: true }; }
  if (!text) return { truncated: false };
  const truncated = text.length > max;
  text = text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*/g, hidden)
    .replace(/((?:^|[^\w])(?:authorization|cookie|x-api-key|password|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|secret)["']?\s*[:=]\s*)[^\r\n]+/gi, '$1' + hidden)
    .replace(/\b(?:bearer\s+[\w.+/=-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{20,})/gi, hidden);
  return { text, truncated };
}

export class Harness {
  private readonly calls = new Map<string, ToolRecord>();
  private remaining = 256 * 1024;
  readonly trace: RequestTrace;

  constructor(private task: Task, command: Invocation) {
    this.trace = task.trace = {
      source: 'captured', ...(!task.operation ? command.envelope : { input: command.input }),
      command: command.command, args: task.captureDetails ? command.args : undefined,
      toolsRecorded: !task.operation && command.toolsRecorded !== false,
    };
  }

  record(updates: ToolUpdate[], elapsed: number) {
    for (const change of updates) {
      const id = change.id?.slice(0, 160) || `call-${this.calls.size + 1}`;
      let entry = this.calls.get(id);
      if (!entry) {
        if (this.calls.size >= 128) { this.trace.omitted = (this.trace.omitted ?? 0) + 1; continue; }
        entry = { id, name: change.name?.slice(0, 160) || 'tool', status: change.status, atMs: elapsed };
        this.calls.set(id, entry);
        (this.trace.tools ??= []).push(entry);
      }
      if (change.name) entry.name = change.name.slice(0, 160);
      entry.status = change.status;
      if (change.status === 'completed' || change.status === 'failed') entry.finishedMs = elapsed;
      if (!this.task.captureDetails) continue;
      for (const field of ['input', 'output'] as const) {
        if (change[field] == null) continue;
        const budget = this.remaining + (entry[field]?.length ?? 0);
        const { text, truncated } = display(change[field], Math.min(16_384, budget));
        if (truncated) entry.truncated = true;
        if (text !== undefined) {
          this.remaining = Math.max(0, budget - text.length);
          entry[field] = text;
        }
      }
    }
  }
}
