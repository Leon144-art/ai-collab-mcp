import { open } from 'node:fs/promises';
import { archiveMarker } from './history.js';
import { ui } from './locale.js';

// The Markdown directory is just a source of candidate IDs. Never render its
// labels or links, use it as a path, or enumerate the raw history on failure.
const windowBytes = 32 * 1024;
export const maxRoots = 20;
export async function recentRoots(path: string, archived: boolean, offset?: number) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(ui('无效的会话索引。', 'Invalid conversation index.'));
    const end = Math.min(offset ?? info.size, info.size);
    const buffer = Buffer.alloc(Math.min(end, windowBytes));
    const start = end - buffer.length;
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const roots = new Map<string, number>();
    // Byte offsets keep multibyte titles intact across "Load more" requests.
    let pos = bytesRead;
    while (pos > 0) {
      const to = buffer[pos - 1] === 10 ? pos - 1 : pos;
      const from = to ? buffer.lastIndexOf(10, to - 1) + 1 : 0;
      if (!from && start) {
        if (pos === bytesRead) pos = 0; // skip a malformed overlong line
        break;
      }
      const line = buffer.toString('utf8', from, to).trimEnd();
      if (line.endsWith(archiveMarker) === archived) {
        const id = /^- \[.*\]\(([a-f0-9-]{36})\/README\.md\)/.exec(line)?.[1];
        if (id) {
          if (roots.size >= maxRoots) break;
          roots.set(id, start + from);
        }
      }
      pos = from;
    }
    return { roots, next: start + pos || undefined };
  } finally { await file.close(); }
}
