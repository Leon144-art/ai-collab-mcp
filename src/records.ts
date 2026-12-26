import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { publicTurn, sourceLabel } from './routing.js';
export { settingsFromEnv } from './settings.js';
export { restoreMaterial } from './task-details.js';
import type { Task } from './types.js';

const idPattern = /^[a-f0-9-]{36}$/;
const quote = (value: string) => {
  let length = 3;
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = '`'.repeat(length);
  return `${fence}text\n${value}\n${fence}`;
};
const title = (value: string) => value.replace(/[\r\n\[\]<>`\\]/g, ' ').trim().slice(0, 80);
const escapeLabel = (value: string) => value.replace(/[\r\n]/g, ' ').replace(/[\\`*_\[\]<>&~|]/g, '\\$&');

// Human-readable display copies only; never used as a source of recipient context.
export class Records {
  constructor(readonly dir: string) {}

  path(task: Pick<Task, 'id' | 'rootId' | 'round'>): string {
    if (!idPattern.test(task.id) || !idPattern.test(task.rootId) || !Number.isSafeInteger(task.round) || task.round < 1) throw new Error('Invalid record identity.');
    return join(this.dir, task.rootId, `${String(task.round).padStart(4, '0')}-${task.id}.md`);
  }

  private async save(path: string, text: string) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, path);
  }

  private async link(path: string, header: string, line: string, marker: string) {
    let previous = header;
    try { previous = await readFile(path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!previous.includes(marker)) await this.save(path, previous + line + '\n');
  }

  async write(original: Task) {
    const task = publicTurn(original);
    const path = this.path(task);
    const filename = `${String(task.round).padStart(4, '0')}-${task.id}.md`;
    const name = task.sessionName && escapeLabel(task.sessionName);
    const round = `第 ${task.round} 轮`;
    const sections = [
      `# ${name || round}`,
      ...(name ? [round] : []),
      `${task.provider}${task.model ? ` / ${task.model}` : ''} · ${task.createdAt}\n\n状态：${task.status} · ${sourceLabel(task)}`,
      `任务 ID：${task.id}${task.sessionId ? `\n\n原生 session：${task.sessionId}` : ''}`,
      task.operation ? '## 原生会话操作\n\n' + quote(JSON.stringify({ operation: task.operation, options: task.controlOptions ?? {}, session_id: task.resumeSessionId }, null, 2))
        : '## 发给对方的任务\n\n' + quote(task.prompt),
      ...(task.context ? ['## 补充材料\n\n' + quote(task.context)] : []),
      ...(task.interjections ?? []).map(i => '## 同轮插话 · ' + (i.source === 'user' ? '用户本人' : '协作卡片') + '\n\n' + quote(i.prompt)),
      '## 对方的回答\n\n' + (task.privateTurn ? '私聊内容已隐藏。' : task.result !== undefined ? quote(task.result) : '尚无返回。'),
      ...(task.error ? ['## 错误\n\n' + quote(task.error)] : []),
    ];
    await this.save(path, sections.join('\n\n') + '\n');
    await this.link(join(this.dir, task.rootId, 'README.md'), `# ${name || '协作对话'}\n\n平台：${task.provider}\n\n会话 ID：${task.rootId}\n\n`,
      `- [第 ${task.round} 轮：${title(task.prompt)}](${filename})`, `](${filename})`);
    return this.linkRoot(task, name);
  }

  linkRoot(task: Task, name = task.sessionName && escapeLabel(task.sessionName)) {
    return this.link(join(this.dir, 'README.md'), '# 协作会话记录\n\n本页供人回看任务、材料和回答。打开记录不调用模型，也不会自动发送给 AI。每轮工具调用的参数与结果仍保留在原聊天中。\n\n',
      `- [${name || '协作对话'}](${task.rootId}/README.md)（${task.provider}，${task.createdAt.slice(0, 10)}，${task.rootId.slice(0, 8)}）`, `](${task.rootId}/README.md)`);
  }
}
