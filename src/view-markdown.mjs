import { element, renderMarkdown } from './markdown-core.mjs';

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

export function renderMessage(body, text, { block, copyButton }) {
  renderMarkdown(body, text, {
    link: href => external(href),
    image: (src, alt) => external(src, '图片 · ' + (alt || '打开链接')),
    formula: math => formula(math, copyButton),
    codeBlock(language, code) {
      const wrap = block(language || '代码', code);
      if (language && code.length < 65536) {
        const pre = wrap.querySelector('pre');
        void import('./view-highlight.mjs').then(module => module.colorize(pre, language, code)).catch(() => {});
      }
      return wrap;
    },
    jump: target => target?.scrollIntoView({ block: 'center' }),
  });
}
