import { spawn } from 'node:child_process';

type Target = {
  provider: string; model: string; cwd: string; prompt: string; id: string;
  initiatorModel?: string; capabilities: readonly string[];
};

export function attachmentMessage(t: Target): string {
  return [
    '接入已有会话，允许后续通过 MCP 续聊？',
    '原历史可能影响回复，新的消息和回答会进入协作记录。',
    '请确认会话已空闲，且属于下列目录。只读模式仍可读取文件。',
    ...(t.provider === 'dsh' ? ['DSH 将在该会话应用指定模型、只读权限和禁止审批设置。'] : []),
    t.provider + ' / ' + t.model, t.id, t.cwd,
    '额外工具权限：' + (t.capabilities.join(', ') || '无'),
    ...(t.initiatorModel ? ['发起方模型（调用方填写）：' + JSON.stringify(t.initiatorModel)] : []),
    '', '首次消息', t.prompt,
  ].join('\n');
}

// No subprocess arguments contain the user's message. Only literal JSON is inserted.
export async function approveAttach(t: Target, signal?: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('Native session attachment requires macOS confirmation.');
  const message = attachmentMessage(t);
  const script = [
    'const app = Application.currentApplication(); app.includeStandardAdditions = true;',
    'const answer = app.displayDialog(' + JSON.stringify(message) +
    ', {withTitle:"AI Collab · 指定会话", buttons:["取消","确认接入"], defaultButton:1, cancelButton:1, givingUpAfter:90});',
    'answer.buttonReturned === "确认接入" && !answer.gaveUp ? "accepted" : "rejected";',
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
