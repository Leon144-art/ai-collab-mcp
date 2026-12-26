import { ui } from './browser-locale.mjs';
import { element, renderMarkdown } from './markdown-core.mjs';

const dangerousScheme = /^\s*(?:javascript|data|blob|vbscript):/i;
const hasScheme = /^[a-z][a-z0-9+.-]*:/i;

function safeHttpUrl(href) {
  if (!href || typeof href !== 'string') return null;
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function safePath(href) {
  if (!href || typeof href !== 'string') return null;
  const value = href.trim();
  if (!value || dangerousScheme.test(value)) return null;
  return value;
}

// Reuse the visible formula nodes when pagination reparses an answer. Each
// body retains only its current render, and leaves the cache when evicted.
const formulaRows = new WeakMap();
let renderTex;

export function renderInlineMarkdown(body, text, options = {}) {
  const previous = formulaRows.get(body);
  let formulas;
  const canOpen = () => !!options.canOpenLink?.();
  renderMarkdown(body, text, {
    partial: options.partial,
    reuse: options.reuse,
    openFile: options.openFile,
    link(href) {
      const url = safeHttpUrl(href);
      if (url) {
        if (canOpen()) {
          const button = element('button', 'md-link');
          button.type = 'button';
          button.title = url;
          button.onclick = e => {
            if (e?.isTrusted && canOpen()) options.openLink?.(url);
          };
          return button;
        }
        const span = element('span', 'md-link disabled');
        span.title = url;
        return span;
      }
      const span = element('span', 'path');
      const path = safePath(href);
      if (path) span.title = path;
      return span;
    },
    onLinkClose(el, href) {
      const url = safeHttpUrl(href);
      if (url) {
        const label = (el.textContent || '').trim();
        if (el.tagName === 'BUTTON' && label && label !== url) {
          el.setAttribute('aria-label', `${label}（${url}）`);
        }
        return;
      }
      const path = safePath(href);
      if (!path || hasScheme.test(path)) return;
      const label = (el.textContent || '').trim();
      if (label && label !== path && !label.includes(path) && path.length <= 160) {
        el.append(element('span', 'path-ref', ' · ' + path));
      }
    },
    image(src, alt) {
      const span = element('span', 'path', ui('图片 · ', 'Image · ') + (alt || ui('未加载', 'Not loaded')));
      const target = safeHttpUrl(src) || safePath(src);
      if (target) span.title = target;
      return span;
    },
    formula(math) {
      formulas ??= [];
      const prior = previous?.[formulas.length];
      let box = prior?.raw === math.raw && prior.display === math.display ? prior.box : null;
      if (!box) {
        box = element('span', math.display ? 'equation' : 'inline-math');
        try {
          renderTex ??= options.loadTex();
          renderTex(math, box);
          box.title = math.tex;
        } catch {
          box.replaceChildren(element('code', '', math.raw));
          box.title = ui('公式未能解析，已保留原文', 'Could not render the formula. Showing the source.');
        }
      }
      formulas.push({ raw: math.raw, display: math.display, box });
      return box;
    },
    codeBlock(language, code) {
      const wrap = element('div', 'md-code');
      if (language) wrap.append(element('div', 'md-lang', language));
      const pre = element('pre');
      pre.append(element('code', '', code));
      wrap.append(pre);
      return wrap;
    },
    jump: target => target && options.jumpToNote?.(target),
  });
  if (formulas) formulaRows.set(body, formulas);
  else if (previous) formulaRows.delete(body);
}
