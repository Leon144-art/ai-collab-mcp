// Parse display coordinates only. The desktop opener checks the task and real paths separately.
export function fileReference(href: string) {
  if (!href || href.length > 4096 || href.includes('?') || /^(?:https?|mailto):/i.test(href)) return;
  const location = /(?:#L|:)([1-9]\d{0,7})(?:[C:]([1-9]\d{0,7}))?(?:-L?([1-9]\d{0,7})(?:C[1-9]\d{0,7})?)?$/i.exec(href);
  let file = location ? href.slice(0, location.index) : href;
  if (file.includes('#')) return;
  const uri = /^(?:file:\/\/(?:localhost)?|(?:vscode|cursor):\/\/file)(?=\/)/i.exec(file);
  if (uri) file = file.slice(uri[0].length);
  try { file = decodeURIComponent(file).replaceAll('\\', '/'); } catch { return; }
  if (/^\/[A-Za-z]:\//.test(file)) file = file.slice(1);
  if (!file || file.startsWith('//') || file.endsWith('/') || /[\p{Cc}\p{Cf}]/u.test(file)
      || file.replace(/^[A-Za-z]:\//, '').includes(':')) return;
  const name = file.slice(file.lastIndexOf('/') + 1);
  if (!name || name === '.' || name === '..') return;
  if (!uri && !location && !/\.[\w+-]+$/.test(name)) return;
  const [, line, column, end] = location ?? [];
  const suffix = line ? ':' + line + (column ? ':' + column : '') : '';
  return { file, line, column, label: name + suffix + (end ? '–' + end : ''), target: file + suffix };
}
