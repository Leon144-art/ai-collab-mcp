import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { object } from './providers/protocol.js';

const family = (value: unknown) => typeof value === 'string' && /^[\p{L}\p{N} _.-]{1,96}$/u.test(value) ? value : undefined;
const size = (value: unknown, fallback: number) => typeof value === 'number' && value >= 8 && value <= 36 ? value : fallback;

function fonts(theme: unknown) {
  const values = object(object(theme)?.fonts);
  return { ui: family(values?.ui), code: family(values?.code) };
}

export function appearance(config: string) {
  const desktop = object(parse(config).desktop);
  return {
    light: fonts(desktop?.appearanceLightChromeTheme),
    dark: fonts(desktop?.appearanceDarkChromeTheme),
    fontSize: size(desktop?.sansFontSize, 14),
    codeSize: size(desktop?.codeFontSize, 12),
  };
}

// Only the standalone viewer loads display preferences. Keep the last valid theme on a partial write.
export function followAppearance(home: string, changed: (value: ReturnType<typeof appearance>) => void) {
  let current = appearance('');
  let timer: NodeJS.Timeout | undefined;
  let revision = 0;
  const update = async () => {
    const version = ++revision;
    try {
      const config = await readFile(join(home, 'config.toml'), 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      const next = appearance(config);
      if (version === revision && JSON.stringify(current) !== JSON.stringify(next)) changed(current = next);
    } catch { /* Font settings must not affect collaboration. */ }
  };
  try {
    const watcher = watch(home, { persistent: false }, (_, file) => {
      if (file && file !== 'config.toml') return;
      clearTimeout(timer);
      timer = setTimeout(update, 100);
    });
    watcher.on('error', () => watcher.close());
  } catch { /* No local Codex configuration. */ }
  void update();
  return () => current;
}
