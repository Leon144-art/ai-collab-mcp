import { ui } from './locale.js';
import { confirmLocal } from './local-dialog.js';

type Target = {
  provider: string; model: string; cwd: string; prompt: string; id: string;
  initiatorModel?: string; capabilities: readonly string[];
};

export function attachmentMessage(t: Target): string {
  return [
    ui('接入已有会话，允许后续通过 MCP 续聊？', 'Attach this session and allow future follow-ups through MCP?'),
    ui('原历史可能影响回复，新的消息和回答会进入协作记录。', 'Prior history may influence replies. New messages and answers will appear in the collaboration record.'),
    ui('请确认会话已空闲，且属于下列目录。只读模式仍可读取文件。', 'Confirm that the session is idle and belongs to the directory below. Read-only mode still allows file reads.'),
    ...(t.provider === 'dsh' ? [ui('DSH 将在该会话应用指定模型、只读权限和禁止审批设置。', 'DSH will use the specified model, read-only permissions and disabled approvals in this session.')] : []),
    t.provider + ' / ' + t.model, t.id, t.cwd,
    ui('额外工具权限：', 'Additional tool permissions: ') + (t.capabilities.join(', ') || ui('无', 'None')),
    ...(t.initiatorModel ? [ui('发起方模型（调用方填写）：', 'Initiator model (caller supplied): ') + JSON.stringify(t.initiatorModel)] : []),
    '', ui('首次消息', 'First message'), t.prompt,
  ].join('\n');
}

// No subprocess arguments contain the user's message. Only literal JSON is inserted.
export async function approveAttach(t: Target, signal?: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('Native session attachment requires macOS confirmation.');
  const ok = await confirmLocal(attachmentMessage(t), ui('AI Collab · 指定会话', 'AI Collab · Attach session'), ui('确认接入', 'Attach'), signal);
  if (!ok) throw new Error('Session attachment cancelled or confirmation unavailable. No task started.');
}
