import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildResultIndex, ResultNavigator } from '../.test-dist/result-view.js';
import { taskResponse } from '../.test-dist/responses.js';

const task = text => ({ id: 'result-test', status: 'completed', finishedAt: '2026-12-02T00:00:00Z', result: text });

test('brief reports bound diagnostics and never duplicate a provider error as an answer', () => {
  const message = 'x'.repeat(127) + '😀'.repeat(2900);
  const report = { task_id: 'failed', status: 'failed', provider: 'claude', error: message, result: message };
  const short = taskResponse(report);
  assert.ok(short.error.length <= 385 && short.error.isWellFormed());
  assert.equal(short.error_truncated, true);
  assert.equal(short.result, undefined);
  const list = taskResponse(report, true);
  assert.ok(list.error.length <= 129 && list.error.isWellFormed());
  assert.deepEqual(taskResponse(report, false, true), { task_id: 'failed', status: 'failed', result: message });
  assert.equal(taskResponse({ ...report, result: 'partial work' }).result, 'partial work');
});

test('short answers beyond the old preview limit return whole; large answers defer body until explicitly requested', () => {
  const navigator = new ResultNavigator();
  const short = '文'.repeat(8000);
  assert.equal(navigator.view(task(short)).result, short);
  const long = '文'.repeat(100000);
  const indexed = navigator.view(task(long));
  assert.equal(indexed.result, undefined);
  assert.equal(indexed.output_total_chars, long.length);
  assert.ok(indexed.result_index.entries.length);
  assert.match(indexed.result_notice, /Large reply/);
  assert.equal(navigator.view(task(long), undefined, undefined, true).result, long);
  assert.equal(navigator.view(task(long), 1000, 80000).result, long.slice(1000, 81000));
  assert.throws(() => new ResultNavigator(0), /threshold/);
});

test('Markdown headings, setext and nested sections are recognized while fenced-code headings are ignored', () => {
  const text = 'opening\n\n# Parent\nintro\n\n```md\n# inside code\n```\n\n## Child\nchild body\n\nNext\n====\nfinal';
  const index = buildResultIndex(text).entries;
  assert.deepEqual(index.map(entry => entry.title), ['Opening text', 'Parent', 'Child', 'Next']);
  assert.equal(index[1].end, text.indexOf('Next\n===='));
  assert.ok(text.slice(index[1].start, index[1].end).includes('child body'));
  const navigator = new ResultNavigator(1);
  const selected = navigator.view(task(text), undefined, undefined, undefined, [index[2].id, index[1].id, index[2].id]);
  assert.equal(selected.result, text.slice(index[1].start, index[1].end));
  assert.equal(selected.result.match(/child body/g).length, 1);
});

test('untitled replies expose paragraphs, lists, code and usable ranges without splitting Unicode pairs', () => {
  const text = 'intro\n\n- first\n- second\n\n~~~js\nconst value = 1;\n~~~\n\n' + '😀'.repeat(5000);
  const entries = buildResultIndex(text).entries;
  assert.ok(entries.some(entry => entry.kind === 'list'));
  assert.ok(entries.some(entry => entry.kind === 'code'));
  assert.ok(entries.filter(entry => entry.kind === 'paragraph').length >= 3);
  for (const entry of entries) {
    assert.ok(entry.start >= 0 && entry.end <= text.length && entry.end > entry.start);
    const slice = text.slice(entry.start, entry.end);
    assert.ok(!/[\uD800-\uDBFF]$/.test(slice));
    assert.ok(!/^[\uDC00-\uDFFF]/.test(slice));
    assert.ok(!entry.preview.includes('�'));
  }
});

test('a single huge titled section is selectable as smaller Unicode-safe pieces or once as a whole', () => {
  const text = '# Title\n\n' + '😀'.repeat(12000);
  const navigator = new ResultNavigator();
  const [whole, ...parts] = navigator.view(task(text)).result_index.entries;
  assert.equal(whole.end, text.length);
  assert.ok(parts.length >= 4);
  assert.ok(parts.every(e => e.end - e.start <= 6000 && text.slice(e.start, e.end).isWellFormed()));
  assert.equal(navigator.view(task(text), undefined, undefined, undefined, parts.map(p => p.id)).result, text);
  assert.equal(navigator.view(task(text), undefined, undefined, undefined, [whole.id, parts[0].id]).result, text);
});

test('large indexes page within a bounded response and preserve all selectable entries', () => {
  const text = Array.from({ length: 90 }, (_, i) => `## Part ${i}\n${'evidence '.repeat(20)}\n`).join('\n');
  const navigator = new ResultNavigator(1);
  let offset = 0;
  const ids = [];
  do {
    const view = navigator.view(task(text), undefined, undefined, undefined, undefined, offset);
    assert.ok(JSON.stringify(view).length < 5000);
    ids.push(...view.result_index.entries.map(entry => entry.id));
    offset = view.result_index.next_offset;
  } while (offset !== null);
  assert.equal(ids.length, 90);
  assert.equal(new Set(ids).size, 90);
  const one = navigator.view(task(text), undefined, undefined, undefined, [ids[89]]);
  assert.ok(one.result.startsWith('## Part 89'));
  const replacement = task(text.replace('Part 0', 'Other0'));
  replacement.finishedAt = '2026-12-02T00:01:00Z';
  assert.equal(navigator.view(replacement).result_index.entries[0].title, 'Other0');
});

test('status-only reads do not return index/body; incompatible or unstable selections fail clearly', () => {
  const navigator = new ResultNavigator(1);
  assert.equal(navigator.view(task('answer'), undefined, undefined, false).result_index, undefined);
  const running = { ...task('partial'), status: 'running' };
  assert.equal(navigator.view(running).result, undefined);
  assert.equal(navigator.view(running, undefined, undefined, true).result, 'partial');
  assert.throws(() => navigator.view(running, undefined, undefined, undefined, ['s1']), /after the task stops/);
  assert.throws(() => navigator.view(task('answer'), undefined, undefined, undefined, ['unknown']), /Unknown result section/);
  assert.throws(() => navigator.view(task('answer'), 0, 1, undefined, ['s1']), /Choose sections/);
  assert.throws(() => navigator.view(task('answer'), undefined, undefined, true, undefined, 0), /Index paging/);
  assert.throws(() => navigator.view(task('answer'), undefined, undefined, false, ['s1']), /cannot be combined/);
  assert.throws(() => navigator.view(task('answer'), 0, 1, false), /cannot be combined/);
});

test('explicit ranges preserve surrogate pairs and report actual boundaries with forward paging progress', () => {
  const navigator = new ResultNavigator();
  const text = 'A😀𝑥B';
  for (let start = 0; start <= text.length + 1; start++) for (let length = 1; length <= 3; length++) {
    const range = navigator.view(task(text), start, length);
    assert.ok(range.result.isWellFormed());
    if (range.next_offset !== null) assert.ok(range.next_offset > start);
    assert.equal(range.result, text.slice(range.output_offset, range.next_offset ?? text.length));
  }
  let offset = 0, rebuilt = '';
  do {
    const range = navigator.view(task(text), offset, 1);
    rebuilt += range.result;
    offset = range.next_offset;
  } while (offset !== null);
  assert.equal(rebuilt, text);
  const adjusted = navigator.view(task('😀B'), 1, 1);
  const delivered = taskResponse({ task_id: 'unicode-range', status: 'completed', ...adjusted });
  assert.equal(delivered.result, '😀');
  assert.equal(delivered.output_offset, 0);
  assert.equal(delivered.next_offset, 2);
});

test('heading previews show body evidence without repeating ATX or setext titles', () => {
  const text = '# Heading\nbody one\n\nOther heading\n===\nbody two';
  const entries = buildResultIndex(text).entries;
  assert.ok(entries[0].preview.startsWith('body one'));
  assert.equal(entries[1].preview, 'body two');
  assert.equal(entries[1].start, text.indexOf('Other heading'));
});

test('pathological fragmentation is coalesced explicitly without losing the original answer', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `paragraph ${i}\n\n`).join('');
  const navigator = new ResultNavigator(1);
  const view = navigator.view(task(text));
  assert.equal(view.result_index.coalesced, true);
  assert.ok(view.result_index.total <= 2050);
  assert.equal(navigator.view(task(text), undefined, undefined, true).result, text);
});

test('very long headings avoid backtracking and preserve literal hashes and closing markers', () => {
  const text = '# meaningful' + ' '.repeat(100000) + 'text\n\n## C#\nbody\n\n## Closed ###\nend';
  const entries = buildResultIndex(text).entries;
  assert.ok(entries[0].title.startsWith('meaningful'));
  assert.equal(entries[1].title, 'C#');
  assert.equal(entries[2].title, 'Closed');
});
