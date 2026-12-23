import type { Task } from './types.js';
import { active } from './types.js';

export interface ResultEntry {
  id: string;
  kind: 'heading' | 'paragraph' | 'list' | 'code' | 'text';
  title: string;
  start: number;
  end: number;
  preview: string;
}
export interface ResultView {
  result?: string;
  result_included: boolean;
  result_truncated: boolean;
  output_offset: number;
  output_total_chars: number;
  next_offset: number | null;
  result_index?: { entries: ResultEntry[]; total: number; next_offset: number | null; coalesced?: boolean };
  result_notice?: string;
  selected_sections?: string[];
}
type Span = { start: number; end: number; kind: ResultEntry['kind']; title?: string; level?: number };
const maxEntries = 2048;
const blockChars = 6000;
// Copy small excerpts so a cached index cannot retain the complete original string.
const excerpt = (text: string, length = 96) => Buffer.from(text.slice(0, cut(text, Math.min(text.length, length))).trim().replace(/\s+/g, ' ') + (text.length > length ? '…' : ''), 'utf8').toString('utf8');
const cut = (text: string, end: number) => end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '') && /[\uDC00-\uDFFF]/.test(text[end] ?? '') ? end - 1 : end;
const headingTitle = (text: string) => {
  const value = text.trimEnd();
  let end = value.length;
  while (end > 0 && value[end - 1] === '#') end--;
  return end < value.length && end > 0 && /[\t ]/.test(value[end - 1]!) ? value.slice(0, end).trimEnd() : value;
};

export function validateResultSelection(hasTask: boolean, offset?: number, limit?: number, include?: boolean, sections?: string[], indexOffset?: number) {
  const selecting = offset !== undefined || limit !== undefined || sections !== undefined || indexOffset !== undefined;
  if (!hasTask && (selecting || include !== undefined)) throw new Error('Result selection requires task_id.');
  if (include === false && selecting) throw new Error('include_result:false cannot be combined with result selectors.');
  if (sections && (!sections.length || offset !== undefined || limit !== undefined || indexOffset !== undefined)) throw new Error('Choose sections without output_offset, output_limit or index_offset.');
  if (indexOffset !== undefined && (include === true || offset !== undefined || limit !== undefined)) throw new Error('Index paging cannot be combined with body retrieval.');
}

export function buildResultIndex(text: string) {
  const headings: Span[] = [];
  const blocks: Span[] = [];
  let block: Span | undefined;
  let fence: { char: string; length: number } | undefined;
  let separated = false;
  let previous: { start: number; text: string } | undefined;
  let tail: number | undefined;
  const flush = (end: number) => {
    if (!block) return;
    for (let start = block.start; start < end;) {
      if (blocks.length >= maxEntries - 1) { tail = start; break; }
      const next = cut(text, Math.min(end, start + blockChars));
      blocks.push({ start, end: next, kind: block.kind });
      start = next;
    }
    block = undefined;
  };
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    const line = text.slice(start, newline < 0 ? end : newline).replace(/\r$/, '');
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (mark && mark[1]![0] === fence.char && mark[1]!.length >= fence.length && line.slice(mark[0].length).trim() === '') { fence = undefined; separated = true; }
      previous = undefined;
    } else if (mark) {
      flush(start);
      block = { start, end, kind: 'code' };
      fence = { char: mark[1]![0]!, length: mark[1]!.length };
      separated = false;
      previous = undefined;
    } else {
      const heading = /^ {0,3}(#{1,6})(?:[\t ]+|$)([\s\S]*)$/.exec(line);
      const setext = previous && /^ {0,3}(=+|-+)\s*$/.exec(line);
      if (heading || setext) {
        if (headings.length >= maxEntries - 1) { tail = heading ? start : previous!.start; break; }
        headings.push({ start: heading ? start : previous!.start, end: text.length, kind: 'heading', level: heading ? heading[1]!.length : setext![1]![0] === '=' ? 1 : 2,
          title: excerpt(heading ? headingTitle(heading[2]!) : previous!.text, 100) || 'Untitled section' });
      }
      if (!line.trim()) separated = true;
      else {
        if (separated) flush(start);
        if (!block) block = { start, end, kind: /^ {0,3}(?:[-+*]|\d+[.)])\s/.test(line) ? 'list' : 'paragraph' };
        separated = false;
      }
      previous = line.trim() && !heading && !setext && !/^\s*(?:[-+*>]|\d+[.)])\s/.test(line) ? { start, text: line } : undefined;
    }
    if (tail !== undefined) break;
    start = end;
  }
  flush(tail ?? text.length);
  let spans = blocks;
  if (headings.length) {
    const stack: Span[] = [];
    for (const heading of headings) {
      while (stack.length && stack[stack.length - 1]!.level! >= heading.level!) stack.pop()!.end = heading.start;
      stack.push(heading);
    }
    spans = headings;
    if (headings[0]!.start > 0) spans = [{ start: 0, end: headings[0]!.start, kind: 'text', title: 'Opening text' }, ...headings];
    // Preserve whole sections, but also offer bounded selections when one heading
    // covers most of the answer. Never split the same child under every ancestor.
    const expanded: Span[] = [];
    let budget = maxEntries - spans.length - 1;
    for (const [index, span] of spans.entries()) {
      expanded.push(span);
      const end = spans[index + 1]?.start ?? tail ?? text.length;
      if (end - span.start <= blockChars || budget <= 0) continue;
      const firstLine = span.kind === 'heading' ? text.indexOf('\n', span.start) : span.start;
      if (firstLine < 0 || end - firstLine <= blockChars) continue;
      for (let start = span.start, part = 1; start < end && budget > 0; part++, budget--) {
        const stop = cut(text, Math.min(start + blockChars, end));
        expanded.push({ start, end: stop, kind: 'text', title: `${span.title} · ${part}` });
        start = stop;
      }
    }
    spans = expanded;
  }
  if (tail !== undefined) spans.push({ start: tail, end: text.length, kind: 'text', title: 'Remaining content (index coalesced)' });
  const entries = spans.map((span, index): ResultEntry => {
    let previewStart = span.start;
    if (span.kind === 'heading') {
      const newline = text.indexOf('\n', span.start);
      previewStart = newline < 0 ? span.end : Math.min(span.end, newline + 1);
      if (!/^ {0,3}#{1,6}(?:[\t ]|$)/.test(text.slice(span.start, previewStart))) {
        const underlineEnd = text.indexOf('\n', previewStart);
        previewStart = underlineEnd < 0 ? span.end : Math.min(span.end, underlineEnd + 1);
      }
    }
    return { id: `s${index + 1}`, kind: span.kind,
      title: span.title ?? `${span.kind} ${index + 1}`, start: span.start, end: span.end,
      preview: excerpt(text.slice(previewStart, Math.min(span.end, previewStart + 160))) };
  });
  return { entries, coalesced: tail !== undefined };
}

export class ResultNavigator {
  private readonly cache = new Map<string, { revision: string; index: ReturnType<typeof buildResultIndex> }>();
  constructor(readonly inlineLimit = 8000) {
    if (!Number.isSafeInteger(inlineLimit) || inlineLimit < 1) throw new Error('Inline result threshold must be a positive safe integer.');
  }

  private index(task: Task) {
    const text = task.result ?? '';
    const revision = `${task.finishedAt ?? ''}:${text.length}`;
    const cached = this.cache.get(task.id);
    if (cached?.revision === revision) return cached.index;
    const index = buildResultIndex(text);
    if (task.finishedAt) {
      this.cache.delete(task.id);
      if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(task.id, { revision, index });
    }
    return index;
  }

  view(task: Task, offset?: number, limit?: number, include?: boolean, sections?: string[], indexOffset?: number): ResultView {
    const text = task.result ?? '';
    validateResultSelection(true, offset, limit, include, sections, indexOffset);
    const base: ResultView = { result_included: false, result_truncated: false, output_offset: offset ?? 0, output_total_chars: text.length, next_offset: null };
    if (include === false || (active(task.status) && include !== true && !sections && offset === undefined && limit === undefined && indexOffset === undefined)) return base;
    if ((sections || indexOffset !== undefined) && active(task.status)) throw new Error('Content indexing is available after the task stops; request partial text explicitly while it runs.');
    if (sections) {
      const index = new Map(this.index(task).entries.map(entry => [entry.id, entry]));
      const ranges = [...new Set(sections)].map(id => {
        const entry = index.get(id);
        if (!entry) throw new Error(`Unknown result section: ${id}`);
        return { start: entry.start, end: entry.end };
      }).sort((a, b) => a.start - b.start);
      const merged: Array<{ start: number; end: number }> = [];
      for (const range of ranges) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ ...range });
      }
      return { ...base, result: merged.map(range => text.slice(range.start, range.end)).join('\n\n'), result_included: true, selected_sections: [...new Set(sections)] };
    }
    if (indexOffset !== undefined || (include !== true && offset === undefined && limit === undefined && text.length > this.inlineLimit)) {
      const index = this.index(task);
      const entries: ResultEntry[] = [];
      let used = 0;
      let next = indexOffset ?? 0;
      while (next < index.entries.length && entries.length < 24) {
        const entry = index.entries[next]!;
        const size = JSON.stringify(entry).length;
        if (entries.length && used + size > 3500) break;
        entries.push(entry); used += size; next++;
      }
      return { ...base, result_index: { entries, total: index.entries.length, next_offset: next < index.entries.length ? next : null, ...(index.coalesced ? { coalesced: true } : {}) },
        result_notice: (text.length > this.inlineLimit ? 'Large reply. ' : 'Content index. ') + 'Choose sections, request include_result:true for the full answer, or use output_offset/output_limit. More index entries: index_offset.' };
    }
    const requestedStart = Math.min(text.length, offset ?? 0);
    const start = cut(text, requestedStart);
    const requestedEnd = limit === undefined ? text.length : Math.min(text.length, requestedStart + limit);
    const end = cut(text, requestedEnd) === requestedEnd ? requestedEnd : requestedEnd + 1;
    return { ...base, output_offset: start, result: text.slice(start, end), result_included: true, result_truncated: start > 0 || end < text.length, next_offset: end < text.length ? end : null };
  }
}
