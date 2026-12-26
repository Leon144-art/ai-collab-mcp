import { ui } from './browser-locale.mjs';
import MarkdownIt from 'markdown-it';
import cjk from 'markdown-it-cjk-friendly';
import footnotes from 'markdown-it-footnote';
import { fileLink, appendFileText } from './file-link.mjs';

const md = MarkdownIt({ html: false, linkify: true, maxNesting: 48 }).use(cjk).use(footnotes);
// Local destinations become text or a file reference, never a navigable URL.
const validate = md.validateLink.bind(md);
md.validateLink = href => validate(href) || /^file:\/\/(?:localhost)?\/(?!\/)/i.test(href);

// A chunk can end inside the long URL of a Markdown file link. The next
// snapshot reparses the original text, including the destination.
md.inline.ruler.after('link', 'partial_file', (state, silent) => {
  if (!state.env.partial || state.src[state.pos] !== '[') return false;
  const end = state.md.helpers.parseLinkLabel(state, state.pos, true);
  if (end < 0 || !/^\((?:file:\/\/\/|(?:vscode|cursor):\/\/file\/|\.?\.?\/)[^\s)]*$/i.test(state.src.slice(end+1))) return false;
  if (!silent) state.push('text', '', 0).content = state.src.slice(state.pos+1, end) + '…';
  state.pos = state.posMax;
  return true;
});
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
    // A price before a code example must not pair with a dollar inside it.
    if (open === '$' && (text[i] === '\n' || text[i] === '`')) return;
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

export const element = (name, cls, text) => {
  const el = document.createElement(name);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

const tags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'blockquote',
  'em', 'strong', 's', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);

// Build only the elements we present. Never inject Markdown HTML or fetch linked images.
export function renderMarkdown(body, text, adapters) {
  const fragment = document.createDocumentFragment();
  const stack = [fragment];
  const links = [];
  const notes = new Map(), refs = new Map();
  const jumpButton = (id, to, label) => {
    const button = element('button', 'note-ref', label);
    button.type = 'button';
    button.onclick = () => adapters.jump(to.get(id));
    return button;
  };
  const render = tokens => {
    for (const token of tokens) {
      if (token.hidden) continue;
      const { type, content, tag, meta } = token;
      const parent = stack.at(-1);
      if (type === 'inline') { render(token.children); continue; }
      if (token.nesting < 0) {
        const closed = stack.pop();
        if (type === 'link_close') {
          const href = links.pop();
          const file = fileLink(href, adapters.openFile);
          if (file) {
            const label = closed.textContent.trim();
            if (label && !/[\\/]/.test(label) && !file.textContent.startsWith(label)) {
              file.prepend(label + ' · ');
            }
            closed.replaceWith(file);
          } else adapters.onLinkClose?.(closed, href);
        }
        continue;
      }
      if (token.nesting > 0) {
        let child;
        if (type === 'link_open') {
          const href = token.attrGet('href') || '';
          links.push(href);
          child = adapters.link(href);
        } else if (type === 'footnote_block_open') {
          child = element('ol', 'notes');
        } else if (type === 'footnote_open') {
          child = element('li');
          notes.set(meta.id, child);
        } else {
          child = element(tags.has(tag) ? tag : 'span');
        }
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
        } else {
          parent.append(child);
        }
        stack.push(child);
        continue;
      }
      switch (type) {
        case 'softbreak': case 'hardbreak': parent.append(element('br')); break;
        case 'hr': parent.append(element('hr')); break;
        case 'code_inline': parent.append(element('code', '', content)); break;
        case 'fence': case 'code_block': {
          const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
          if (language === 'math') parent.append(adapters.formula({ tex: token.content, raw: token.content, display: true }));
          else parent.append(adapters.codeBlock(language, token.content.replace(/\n$/, '')));
          break;
        }
        case 'formula': parent.append(adapters.formula(meta)); break;
        case 'image': parent.append(adapters.image(token.attrGet('src') || '', content)); break;
        case 'footnote_ref': {
          const ref = jumpButton(meta.id, notes, '[' + (meta.id + 1) + ']');
          refs.set(meta.id, ref);
          parent.append(ref);
          break;
        }
        case 'footnote_anchor': parent.append(jumpButton(meta.id, refs, '↩')); break;
        default: {
          const li = parent.tagName === 'LI' ? parent : parent.parentElement?.tagName === 'LI' ? parent.parentElement : null;
          const task = li && !parent.firstChild && !parent.previousElementSibling?.matches('p') && /^\[([ xX])\]\s+/.exec(content);
          if (task) {
            li.classList.add('task');
            const done = task[1] !== ' ';
            const check = element('span', done ? 'check done' : 'check', done ? '✓' : '');
            check.setAttribute('aria-label', done ? ui('已完成', 'Completed') : ui('待完成', 'Not completed'));
            parent.append(check, content.slice(task[0].length));
          } else if (type === 'text' && !links.length) {
            appendFileText(parent, content, adapters.openFile);
          } else {
            parent.append(content);
          }
        }
      }
    }
  };
  render(md.parse(text, { partial: adapters.partial }));
  // Keep unchanged leading blocks and the reader's selection while streaming.
  // Footnote handlers point to nodes in the current render.
  if (adapters.reuse && !refs.size && body.firstChild?.isEqualNode) {
    let old = body.firstChild;
    while (old && fragment.firstChild && old.isEqualNode(fragment.firstChild)) {
      old = old.nextSibling;
      fragment.firstChild.remove();
    }
    while (old) { const next = old.nextSibling; old.remove(); old = next; }
    body.append(fragment);
  } else body.replaceChildren(fragment);
  body.classList.add('formatted');
}
