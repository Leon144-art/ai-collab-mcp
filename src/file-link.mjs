import { ui } from './browser-locale.mjs';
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
    panel.setAttribute('aria-label', ui('文件位置', 'File location'));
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
    if (open) action(ui('在 VS Code 中打开', 'Open in VS Code'), async b => {
      try { await open(href); panel.close(); }
      catch { b.textContent = ui('无法打开，请复制位置', 'Could not open. Copy the location instead.'); }
    });
    action(ui('复制位置', 'Copy location'), async b => {
      try { await navigator.clipboard.writeText(ref.target); b.textContent = ui('已复制', 'Copied'); }
      catch { b.textContent = ui('请选中上方位置复制', 'Select the location above to copy it'); }
    });
    action(ui('关闭', 'Close'), () => panel.close());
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
