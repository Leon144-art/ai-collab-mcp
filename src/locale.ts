import { AsyncLocalStorage } from 'node:async_hooks';

type Language = 'en' | 'zh-CN';

function language(value: unknown): Language | undefined {
  if (value === 'en' || value === 'zh-CN') return value;
  if (typeof value !== 'string') return;
  const match = /^(en|zh)(?:[-_][a-z0-9]+)*(?:[.@][\w-]+)*$/i.exec(value.trim());
  if (match) return match[1]!.toLowerCase() === 'en' ? 'en' : 'zh-CN';
}

export function resolveLocale(env: NodeJS.ProcessEnv, client?: unknown): Language {
  const selected = language(env.AI_COLLAB_LOCALE) ?? language(client);
  if (selected) return selected;
  const system = env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
  return language(system) ?? 'zh-CN';
}

// One stdio connection per server. Never change process.env or persist a client's preference.
let connection = language(process.env.AI_COLLAB_LOCALE);
export const automatic = !connection;
let request: AsyncLocalStorage<Language> | undefined;
export const currentLocale = () => request?.getStore() ?? (connection ??= resolveLocale(process.env));
export const ui = (zh: string, en: string) => currentLocale() === 'en' ? en : zh;

function hint(meta?: Record<string, unknown>) {
  return language(meta?.['openai/locale']) ?? language(meta?.['webplus/i18n']) ?? language(meta?.locale);
}

export function initializeLocale(meta?: Record<string, unknown>) {
  if (automatic) connection = resolveLocale(process.env, hint(meta));
}

// An iframe or individual call may know more than the initial handshake.
// Only pay for async context propagation when the language actually differs.
export function withLocale<T>(meta: Record<string, unknown> | undefined, run: () => T): T {
  const selected = automatic && hint(meta);
  if (!selected || selected === currentLocale()) return run();
  return (request ??= new AsyncLocalStorage<Language>()).run(selected, run);
}
