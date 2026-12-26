import { fileReference } from './file-reference.js';

let active;
export function fileLink(href, open) {
  const ref = fileReference(href);
  if (!ref) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-ref';
  button.textContent = ref.label;
  button.title = ref.target;
  button.setAttribute('aria-haspopup', 'dialog');
  button.onclick = event => {
    if (!event.isTrusted) return;
    active?.remove();
    const panel = active = document.createElement('dialog');
    panel.className = 'file-location';
    panel.setAttribute('aria-label', '文件位置');
    const path = document.createElement('div');
    path.textContent = ref.target;
    panel.append(path);
    const action = (label, run) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.onclick = async e => {
        if (!e.isTrusted || b.disabled) return;
        b.disabled = true;
        try { await run(b); } finally { b.disabled = false; }
      };
      panel.append(b);
    };
    if (open) action('在 VS Code 中打开', async b => {
      try { await open(href); panel.close(); }
      catch { b.textContent = '无法打开，请复制位置'; }
    });
    action('复制位置', async b => {
      try { await navigator.clipboard.writeText(ref.target); b.textContent = '已复制'; }
      catch { b.textContent = '请选中上方位置复制'; }
    });
    action('关闭', () => panel.close());
    panel.onclose = () => { panel.remove(); if (active === panel) active = null; };
    panel.onclick = e => { if (e.target === panel) panel.close(); };
    document.body.append(panel);
    panel.showModal();
  };
  return button;
}

// Only scan ordinary prose. The Markdown renderer handles links and code separately.
export function appendFileText(parent, content, open) {
  if (!content.includes('/') || !content.includes('://') && !/#L\d|:\d/.test(content)) {
    parent.append(content);
    return;
  }
  let cursor = 0;
  for (const hit of content.matchAll(/(?:^|[\s(（：])((?:file:\/\/(?:localhost)?\/|(?:vscode|cursor):\/\/file\/)[^\s<>`，。；：）)]+|[.\w-]*\/[.\w/-]+(?:#L|:)\d+(?:(?:-L?|:|C)\d+)?)/gi)) {
    const raw = hit[1].replace(/[.,;]+$/, '');
    const file = fileLink(raw, open);
    if (!file) continue;
    const start = hit.index + hit[0].length - hit[1].length;
    parent.append(content.slice(cursor, start), file);
    cursor = start + raw.length;
  }
  parent.append(content.slice(cursor));
}
