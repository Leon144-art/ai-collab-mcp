import { ui } from './locale.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { allowedModels, limitsFor } from './model-policy.js';
import { platformDescription, providerIds, type Provider } from './platforms.js';
import { hasBaselineShell } from './task-capabilities.js';
import { cardDefaults, saveDefaults, type Defaults } from './permission-defaults.js';
import type { Manager } from './manager.js';
import type { InlineEvent } from './inline-server.js';
import { HistoryBin, trashedRoots, type Change } from './history-bin.js';
import { listItem, location, organize, readProjects } from './replay-projects.js';
import { maxRoots, recentRoots } from './recent.js';
import { InlineCards } from './inline.js';

type Navigation = Exclude<Extract<InlineEvent, { revision?: string }>['action'], 'sync'>;
type Section = 'recent' | 'archived' | 'trash';
type Selection = { provider: Provider; model: string };
type Preference = Selection & { draft_id?: string; defaults: Defaults };
type ReplayEvent = { section?: Section; selection?: Selection; action: 'list' | 'open' | 'location' | 'model_defaults' | Navigation; key?: string; task?: string; index?: number; offset?: number; pages?: number };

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
  // One bounded policy read. Only the first request needs the selector list.
  // No task, per-model inventory, CLI lookup or active card is required.
  private async defaults(selection?: Selection) {
    const { modelPolicy, store } = this.manager;
    const policy = await modelPolicy.read();
    const targets = selection ? undefined : providerIds.map(provider => ({
      provider, models: allowedModels(policy, provider),
    })).filter(t => t.models.length);
    if (!selection) {
      const first = targets?.[0];
      if (!first?.models[0]) return { targets };
      selection = { provider: first.provider, model: first.models[0] };
    }
    const { provider, model } = selection;
    modelPolicy.check(policy, provider, model);
    const available = platformDescription(provider).optional_task_capabilities;
    const defaults = available.length
      ? await cardDefaults(store, provider, model, limitsFor(policy, provider, model)).catch(() => null)
      : undefined;
    return { targets, provider, model, available, nativeShell: hasBaselineShell(provider), defaults };
  }

  private savePreference({ provider, model, defaults, draft_id }: Preference, signal: AbortSignal) {
    if (!platformDescription(provider).optional_task_capabilities.length || !Object.keys(defaults).length)
      throw Error('Unsupported model defaults');
    const { modelPolicy, store } = this.manager;
    return store.locked(async () => {
      const policy = await modelPolicy.assertAllowed(provider, model);
      signal.throwIfAborted();
      return { defaults: await saveDefaults(store, provider, model, limitsFor(policy, provider, model), draft_id, defaults) };
    });
  }

  manage(input: Omit<Change,'action'> & { action: Change['action'] | 'organize' | 'save_defaults'; edit?: unknown; preference?: Preference }, signal: AbortSignal) {
    if (input.key !== this.listKey) throw Error('Invalid history key');
    if (input.action === 'save_defaults') {
      if (!input.preference || input.edit || input.token || input.task) throw Error('Invalid preferences');
      return this.savePreference(input.preference, signal);
    }
    if (input.preference) throw Error('Unexpected preferences');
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
      } else {
        const page = await recentRoots(join(store.records.dir, 'README.md'), section === 'archived', offset);
        roots = page.roots.keys();
        next = page.next;
      }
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
    if (action === 'model_defaults') {
      if (key !== this.listKey || task || index !== undefined || offset !== undefined || input.pages || input.section)
        throw Error('Invalid settings request');
      return this.defaults(input.selection);
    }
    if (input.selection) throw Error('Unexpected model selection');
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
