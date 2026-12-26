import { ui } from './locale.js';
import { spawn } from 'node:child_process';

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
  const message = attachmentMessage(t);
  const confirm = JSON.stringify(ui('确认接入', 'Attach'));
  const cancel = JSON.stringify(ui('取消', 'Cancel'));
  const title = JSON.stringify(ui('AI Collab · 指定会话', 'AI Collab · Attach session'));
  const script = [
    'const app = Application.currentApplication(); app.includeStandardAdditions = true;',
    'const answer = app.displayDialog(' + JSON.stringify(message) +
    `, {withTitle:${title}, buttons:[${cancel},${confirm}], defaultButton:1, cancelButton:1, givingUpAfter:90});`,
    `answer.buttonReturned === ${confirm} && !answer.gaveUp ? "accepted" : "rejected";`,
  ].join('\n');
  const ok = await new Promise<boolean>(resolve => {
    const p = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
      stdio: ['pipe','pipe','ignore'], timeout: 95000, signal,
    });
    let result = '';
    p.stdout.on('data', chunk => { result += chunk; });
    p.on('error', () => resolve(false));
    p.stdin.on('error', () => resolve(false));
    p.on('close', code => resolve(code === 0 && result.trim() === 'accepted'));
    p.stdin.end(script);
  });
  if (!ok) throw new Error('Session attachment cancelled or confirmation unavailable. No task started.');
}
