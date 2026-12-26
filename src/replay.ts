import { ui } from './locale.js';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Manager } from './manager.js';
import type { InlineEvent } from './inline-server.js';
import { InlineCards } from './inline.js';

type Navigation = Exclude<Extract<InlineEvent, { revision?: string }>['action'], 'sync'>;
type ReplayEvent = { action: 'list' | 'open' | Navigation; key?: string; task?: string; index?: number; offset?: number };

// The Markdown directory is just a source of candidate IDs. Never render its
// labels or links, use it as a path, or enumerate the raw history on failure.
const windowBytes = 32 * 1024;
const maxRoots = 20;
async function recentRoots(path: string) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(ui('无效的会话索引。', 'Invalid conversation index.'));
    const { size } = info;
    const buffer = Buffer.alloc(Math.min(size, windowBytes));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
    if (size > buffer.length) lines.shift(); // the first line may be partial
    const roots = new Set<string>();
    for (const line of lines.reverse()) {
      const id = /^- \[.*\]\(([a-f0-9-]{36})\/README\.md\)/.exec(line)?.[1];
      if (id) roots.add(id);
      if (roots.size >= maxRoots) break;
    }
    return roots;
  } finally { await file.close(); }
}

export class Replay {
  // Separate bindings keep replay traffic out of the live cards' LRU and
  // prevent either interface from using keys minted for the other.
  private readonly cards: InlineCards;
  private readonly listKey = randomUUID();
  constructor(private readonly manager: Manager, private readonly editor = false) { this.cards = new InlineCards(manager); }

  openReference(key: string, id: string, href: string, root: string, signal: AbortSignal) {
    return this.cards.openReference(key, id, href, root, signal);
  }

  private async list(signal: AbortSignal) {
    const { store } = this.manager;
    const items = [];
    let roots;
    try { roots = await recentRoots(join(store.records.dir, 'README.md')); }
    catch (error) {
      return { key: this.listKey, items: [], notice: (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? ui('暂无会话索引，也可输入完整 ID 打开。', 'No index yet. Enter a full ID to open a conversation.') : ui('无法读取会话索引，请刷新或输入完整 ID。', 'Cannot read the index. Refresh or enter a full ID.') };
    }
    let unavailable = false;
    for (const id of roots) {
      signal.throwIfAborted();
      try {
        const root = await store.read(id, id, false);
        if (root.privateTurn || root.round !== 1 || root.parentId) continue;
        items.push({ id, title: (root.sessionName ?? root.sidebar?.title)?.slice(0, 80), model: (root.reportedModel || root.model || root.provider).slice(0, 128),
          created: root.createdAt.slice(0, 32) });
      } catch { unavailable = true; }
    }
    const notice = unavailable ? ui('部分索引记录不可用。', 'Some entries are unavailable.') : !items.length ? ui('暂时没有可回看的公开会话。', 'No public conversations yet.') : undefined;
    return { key: this.listKey, items, notice };
  }

  async handle(input: ReplayEvent, signal: AbortSignal) {
    signal.throwIfAborted();
    const { action, task, key, index, offset } = input;
    if (action === 'list') return this.list(signal);
    if (!task || !key) throw new Error(ui('请重新选择会话。', 'Select the conversation again.'));
    if (action === 'open') {
      if (key !== this.listKey) throw new Error(ui('请刷新列表后重试。', 'Refresh the list and try again.'));
      const binding = randomUUID();
      const tail = await this.cards.attach(binding, task, 'replay');
      if (!tail.rootId || !Number.isSafeInteger(tail.round) || tail.round < 1) throw new Error(ui('会话标识不完整。', 'Incomplete conversation ID.'));
      const turn = await this.cards.handle({ action: 'sync', key: binding, task: tail.id }, signal);
      if (!('id' in turn) || turn.next) throw new Error(ui('会话已更新，请重新打开。', 'The conversation changed. Reopen it.'));
      return { card: { key: binding, task: tail.id, initiator: tail.initiatorModel,
        editor: this.editor ? 'vscode' : undefined }, root: tail.rootId, turn };
    }
    return this.cards.handle({ action, task, key, index, offset }, signal);
  }
}
