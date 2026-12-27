import { ui } from './locale.js';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Manager } from './manager.js';
import type { InlineEvent } from './inline-server.js';
import { HistoryBin, trashedRoots, type Change } from './history-bin.js';
import { listItem, location, organize, readProjects } from './replay-projects.js';
import { archiveMarker } from './history.js';
import { InlineCards } from './inline.js';

type Navigation = Exclude<Extract<InlineEvent, { revision?: string }>['action'], 'sync'>;
type Section = 'recent' | 'archived' | 'trash';
type ReplayEvent = { section?: Section; action: 'list' | 'open' | 'location' | Navigation; key?: string; task?: string; index?: number; offset?: number; pages?: number };

// The Markdown directory is just a source of candidate IDs. Never render its
// labels or links, use it as a path, or enumerate the raw history on failure.
const windowBytes = 32 * 1024;
const maxRoots = 20;
async function recentRoots(path: string, archived: boolean, offset?: number) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(ui('无效的会话索引。', 'Invalid conversation index.'));
    const end = Math.min(offset ?? info.size, info.size);
    const buffer = Buffer.alloc(Math.min(end, windowBytes));
    const start = end - buffer.length;
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const roots = new Set<string>();
    // Byte offsets keep multibyte titles intact across "Load more" requests.
    let pos = bytesRead;
    while (pos > 0) {
      const to = buffer[pos - 1] === 10 ? pos - 1 : pos;
      const from = to ? buffer.lastIndexOf(10, to - 1) + 1 : 0;
      if (!from && start) {
        if (pos === bytesRead) pos = 0; // skip a malformed overlong line
        break;
      }
      const line = buffer.toString('utf8', from, to).trimEnd();
      if (line.endsWith(archiveMarker) === archived) {
        const id = /^- \[.*\]\(([a-f0-9-]{36})\/README\.md\)/.exec(line)?.[1];
        if (id) {
          if (roots.size >= maxRoots) break;
          roots.add(id);
        }
      }
      pos = from;
    }
    return { roots, next: start + pos || undefined };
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

  private bin?: HistoryBin;
  manage(input: Omit<Change,'action'> & { action: Change['action'] | 'organize'; edit?: unknown }, signal: AbortSignal) {
    if (input.key !== this.listKey) throw Error('Invalid history key');
    if (input.action === 'organize') {
      if (input.task || input.token || !input.edit) throw Error('Invalid edit');
      return organize(this.manager.store, input.edit, signal);
    }
    if (input.edit) throw Error('Unexpected edit');
    return (this.bin ??= new HistoryBin(this.manager.store)).change({ ...input, action:input.action }, signal);
  }

  private async list(signal: AbortSignal, section: Section = 'recent', offset?: number) {
    const { store } = this.manager;
    const items = [];
    let incomplete = false;
    const projects = await readProjects(store).catch(() => { incomplete = true; return []; });
    let roots, next;
    try {
      if (section === 'trash') {
        const ids = await trashedRoots(store);
        const start = offset ?? 0;
        roots = ids.slice(start, start + maxRoots);
        if (ids.length > start + maxRoots) next = start + maxRoots;
      } else ({ roots, next } = await recentRoots(join(store.records.dir, 'README.md'), section === 'archived', offset));
    }
    catch (error) {
      return { key: this.listKey, projects, items: [], notice: (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? ui('暂无会话索引，也可输入完整 ID 打开。', 'No index yet. Enter a full ID to open a conversation.') : ui('无法读取会话索引，请刷新或输入完整 ID。', 'Cannot read the index. Refresh or enter a full ID.') };
    }
    let unavailable = false;
    const candidates = [...roots];
    // Bound concurrent reads even if the catalog contains thousands of entries.
    for (let i=0; i<candidates.length; i+=4) {
      signal.throwIfAborted();
      const batch = await Promise.allSettled(candidates.slice(i,i+4).map(id=>listItem(store,id,projects,section==='trash')));
      for (const entry of batch) {
        if (entry.status==='fulfilled') {
          const { unavailable: missing, ...item } = entry.value;
          if (missing) incomplete = true;
          items.push(item);
        }
        else unavailable = true;
      }
    }
    const notice = incomplete ? ui('部分整理信息不可用，已显示原始记录。','Some labels are unavailable. Showing original entries.') :
      unavailable ? ui('部分索引记录不可用。', 'Some entries are unavailable.') :
      items.length || offset || next ? undefined : section === 'trash' ? ui('回收站为空。', 'Trash is empty.') :
      section === 'archived' ? ui('还没有已归档的会话。', 'No archived conversations.') : ui('暂时没有可回看的公开会话。', 'No public conversations yet.');
    return { key: this.listKey, projects, items, notice, next };
  }

  async handle(input: ReplayEvent, signal: AbortSignal) {
    signal.throwIfAborted();
    const { action, task, key, index, offset } = input;
    if (action === 'list') return this.list(signal, input.section, offset);
    if (!task || !key) throw new Error(ui('请重新选择会话。', 'Select the conversation again.'));
    if (action === 'location') {
      if (key !== this.listKey || input.section==='trash') throw Error('Invalid history key');
      return location(this.manager.store,task);
    }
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
    return this.cards.handle({ action, task, key, index, offset, pages: input.pages }, signal);
  }
}
