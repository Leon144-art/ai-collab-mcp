import MarkdownIt from 'markdown-it';
import cjk from 'markdown-it-cjk-friendly';
import footnotes from 'markdown-it-footnote';

const md = MarkdownIt({ html: false, linkify: true, maxNesting: 48 }).use(cjk).use(footnotes);
const environments = /^\\begin\{((?:equation|align|alignat|aligned|alignedat|gather|gathered|multline|displaymath|split|cases|[pbBvV]?matrix|smallmatrix|array)\*?)\}/;

function delimiter(text, start) {
  if (text[start] === '$') {
    if (text[start + 1] === '$') return ['$$', '$$', true];
    if (!/\s/.test(text[start + 1] || ' ')) return ['$', '$', false];
  }
  if (text[start] !== '\\') return;
  if (text[start + 1] === '(') return ['\\(', '\\)', false];
  if (text[start + 1] === '[') return ['\\[', '\\]', true];
  if (!text.startsWith('\\begin{', start)) return;
  const begin = environments.exec(text.slice(start, start + 40));
  if (begin) return [begin[0], '\\end{' + begin[1] + '}', true, true];
}

// Run inside the Markdown parser so code, escapes and literal currency stay literal.
function mathAt(text, start, end) {
  const pair = delimiter(text, start);
  if (!pair) return;
  const [open, close, display, keep] = pair;
  const left = start + open.length;
  for (let i = left; i < end && i - left < 32768; i++) {
    if (open === '$' && text[i] === '\n') return;
    if (text.startsWith(close, i)) {
      if (i === left || i + close.length > end) return;
      if (open === '$' && (/\s/.test(text[i - 1]) || /[\d$]/.test(text[i + 1] || ''))) return;
      const after = i + close.length;
      const raw = text.slice(start, after);
      const tex = keep ? raw : text.slice(left, i).trim();
      if (!tex) return;
      return { after, display, tex, raw };
    }
    if (text[i] === '\\') i++;
  }
}
md.inline.ruler.before('escape', 'formula', (state, silent) => {
  const math = mathAt(state.src, state.pos, state.posMax);
  if (!math) return false;
  if (!silent) state.push('formula', '', 0).meta = math;
  state.pos = math.after;
  return true;
});
md.block.ruler.before('fence', 'math_block', (state, start, end, silent) => {
  if (state.sCount[start] - state.blkIndent >= 4) return false;
  const offset = state.bMarks[start] + state.tShift[start];
  if (!delimiter(state.src, offset)?.[2]) return false;
  const math = mathAt(state.src, offset, state.eMarks[end - 1]);
  if (!math) return false;
  let line = start;
  while (line < end && state.eMarks[line] < math.after) line++;
  if (line >= end || state.src.slice(math.after, state.eMarks[line]).trim()) return false;
  if (!silent) {
    const token = state.push('formula', '', 0);
    token.meta = math;
    token.map = [start, line + 1];
    state.line = line + 1;
  }
  return true;
}, { alt: ['paragraph', 'reference', 'list', 'blockquote'] });
md.inline.ruler.before('html_inline', 'br', (state, silent) => {
  if (state.src[state.pos] !== '<') return false;
  const tag = /^<br\s*\/?>/i.exec(state.src.slice(state.pos, state.pos + 12));
  if (!tag) return false;
  if (!silent) state.push('hardbreak', 'br', 0);
  state.pos += tag[0].length;
  return true;
});

const element = (name, cls, text) => {
  const el = document.createElement(name);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

function formula(math, copyButton) {
  const box = element('span', math.display ? 'equation' : 'inline-math');
  const content = element('span', 'tex', math.raw);
  box.append(content);
  if (math.display) box.append(copyButton('公式源代码', () => math.tex));
  void import('temml').then(({ default: tex }) => {
    const fragment = element('span');
    tex.render(math.tex, fragment, { displayMode: math.display, trust: false, throwOnError: true, maxSize: [24, 480], maxExpand: 1000 });
    content.replaceChildren(...fragment.childNodes);
    content.title = math.tex;
  }).catch(() => {
    content.classList.add('unparsed');
    content.title = '公式未能解析，已保留原文';
  });
  return box;
}

function external(href, label) {
  const tag = /^(https?:\/\/|mailto:)/i.test(href || '') ? element('a', '', label) : element('span', 'path', label);
  if (tag.tagName === 'A') {
    tag.href = href;
    tag.rel = 'noopener noreferrer';
    tag.target = '_blank';
    tag.referrerPolicy = 'no-referrer';
  }
  if (href) tag.title = href;
  return tag;
}

function codeBlock(token, block, copyButton) {
  const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
  if (language === 'math') return formula({ tex: token.content, raw: token.content, display: true }, copyButton);
  const code = token.content.replace(/\n$/, '');
  const wrap = block(language || '代码', code);
  if (language && code.length < 65536) {
    const pre = wrap.querySelector('pre');
    void import('./view-highlight.mjs').then(module => module.colorize(pre, language, code)).catch(() => {});
  }
  return wrap;
}

const tags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'blockquote',
  'em', 'strong', 's', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);

// Build only the elements we present. Never inject Markdown HTML or fetch linked images.
export function renderMessage(body, text, { block, copyButton }) {
  const fragment = document.createDocumentFragment();
  const stack = [fragment];
  const notes = new Map(), refs = new Map();
  const jump = (id, to, label) => {
    const button = element('button', 'note-ref', label);
    button.onclick = () => to.get(id)?.scrollIntoView({ block: 'center' });
    return button;
  };
  const render = tokens => {
    for (const token of tokens) {
      if (token.hidden) continue;
      const { type, content, tag, meta } = token;
      const parent = stack.at(-1);
      if (type === 'inline') { render(token.children); continue; }
      if (token.nesting < 0) { stack.pop(); continue; }
      if (token.nesting > 0) {
        let child;
        if (type === 'link_open') child = external(token.attrGet('href'));
        else if (type === 'footnote_block_open') child = element('ol', 'notes');
        else if (type === 'footnote_open') {
          child = element('li');
          notes.set(meta.id, child);
        } else child = element(tags.has(tag) ? tag : 'span');
        if (tag === 'ol' && token.attrGet('start')) child.start = Number(token.attrGet('start'));
        if (tag === 'td' || tag === 'th') {
          const align = /text-align:(left|right|center)/.exec(token.attrGet('style') || '');
          if (align) child.style.textAlign = align[1];
        }
        if (tag === 'table') {
          const scroller = element('div', 'table-wrap');
          scroller.tabIndex = 0;
          scroller.append(child);
          parent.append(scroller);
        } else parent.append(child);
        stack.push(child);
        continue;
      }
      switch (type) {
        case 'softbreak': case 'hardbreak': parent.append(element('br')); break;
        case 'hr': parent.append(element('hr')); break;
        case 'code_inline': parent.append(element('code', '', content)); break;
        case 'fence': case 'code_block': parent.append(codeBlock(token, block, copyButton)); break;
        case 'formula': parent.append(formula(meta, copyButton)); break;
        case 'image': parent.append(external(token.attrGet('src'), '图片 · ' + (content || '打开链接'))); break;
        case 'footnote_ref': {
          const ref = jump(meta.id, notes, '[' + (meta.id + 1) + ']');
          refs.set(meta.id, ref);
          parent.append(ref);
          break;
        }
        case 'footnote_anchor': parent.append(jump(meta.id, refs, '↩')); break;
        default: {
          const li = parent.tagName === 'LI' ? parent : parent.parentElement?.tagName === 'LI' ? parent.parentElement : null;
          const task = li && !parent.firstChild && !parent.previousElementSibling?.matches('p') && /^\[([ xX])\]\s+/.exec(content);
          if (task) {
            li.classList.add('task');
            const done = task[1] !== ' ';
            const check = element('span', done ? 'check done' : 'check', done ? '✓' : '');
            check.setAttribute('aria-label', done ? '已完成' : '待完成');
            parent.append(check, content.slice(task[0].length));
          } else parent.append(content);
        }
      }
    }
  };
  render(md.parse(text, {}));
  body.replaceChildren(fragment);
  body.classList.add('formatted');
}
