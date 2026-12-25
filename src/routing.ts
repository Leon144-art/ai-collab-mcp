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
  if (task.source === 'initiator' || task.source === 'user') return task.source;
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
    visibility: 'conversation' as const,
    reply_required: !task.operation,
    ...(answered ? { reply: {
      message_id: task.id + '/reply', in_reply_to: task.id, sender: 'agent' as const,
      recipient: sender, reply_required: false as const,
    } } : {}),
  };
}

export function sourceLabel(task: Task) {
  return { initiator: '发起方', user: '用户本人', system: '系统操作', unknown: '来源未记录' }[sourceOf(task)];
}
