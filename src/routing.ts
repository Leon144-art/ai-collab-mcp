import { ui } from './locale.js';
import type { Task } from './types.js';

// A local turn has exactly one request. Its ID survives reconnects, unlike a
// transport request ID. Native session IDs and display names are not addresses.
export interface TurnTarget {
  conversationId: string;
  taskId: string;
  round: number;
}

export function assertConversation(task: Task, expected?: string) {
  if (expected !== undefined && task.rootId !== expected) {
    throw new Error('Task does not belong to the selected conversation.');
  }
}

export function assertTurn(task: Task, target: TurnTarget) {
  assertConversation(task, target.conversationId);
  if (!target.conversationId || task.id !== target.taskId ||
      !Number.isSafeInteger(target.round) || target.round < 1 || task.round !== target.round) {
    throw new Error('The selected turn has changed. Review the conversation before sending.');
  }
}

export function sourceOf(task: Task) {
  if (task.operation) return 'system';
  if (task.source === 'card' || task.source === 'initiator' || task.source === 'user') return task.source;
  return 'unknown'; // Never infer an identity from old prompts, titles or tool output.
}

// Derive from the turn. No parallel message log or repeated bodies.
// All participants in the current turn share its conversation scope. A system
// operation or a delivered answer never requests an additional model reply.
export function messageRoute(task: Task) {
  const sender = sourceOf(task);
  const answered = !task.operation && task.status === 'completed' && !!task.result;
  return {
    conversation_id: task.rootId,
    message_id: task.id,
    round: task.round,
    sender,
    recipient: 'agent' as const,
    visibility: task.privateTurn ? 'direct' as const : 'conversation' as const,
    reply_required: !task.operation,
    ...(task.includesNotice ? { notice: { sender: task.includesCardNotice ? 'card' : 'user', recipient: 'agent', reply_required: false } } : {}),
    ...(answered ? { reply: {
      message_id: task.id + '/reply', in_reply_to: task.id, sender: 'agent' as const,
      recipient: sender, reply_required: false as const,
    } } : {}),
  };
}

// The native context still contains the direct turn. Only local display
// copies and bridge responses are filtered. Never feed this copy to the CLI.
export function publicTurn(task: Task): Task {
  if (!task.privateTurn) return task;
  return {
    id: task.id, rootId: task.rootId, round: task.round, parentId: task.parentId, continuedBy: task.continuedBy,
    provider: task.provider, status: task.status, createdAt: task.createdAt, finishedAt: task.finishedAt,
    cwd: task.cwd, access: task.access, contextMode: task.contextMode, timeoutSeconds: task.timeoutSeconds,
    model: task.model, sessionPolicy: task.sessionPolicy, sessionId: task.sessionId, resumeSessionId: task.resumeSessionId,
    privateTurn: true, sharedAgain: task.sharedAgain, source: 'user', prompt: ui('私聊内容已隐藏', 'Private content hidden'),
    continuationError: task.continuationError, notice: task.notice,
  };
}

// Compare the CLI report with the resolved launch ID, not the user's alias.
export function modelReport(task: Task) {
  if (!task.reportedModel) return 'unreported';
  if (!task.model) return 'reported';
  return task.reportedModel === task.model ? 'matched' : 'different';
}

export function sourceLabel(task: Task) {
  return { initiator: ui('发起方', 'Initiator'), user: ui('用户本人', 'User'), card: ui('卡片插话', 'Card interjection'), system: ui('系统操作', 'System action'), unknown: ui('来源未记录', 'Unknown sender') }[sourceOf(task)];
}
