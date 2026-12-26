// Resolve once per server. The language never comes from task input or a file path.
export function resolveLocale(env: NodeJS.ProcessEnv) {
  const choice = env.AI_COLLAB_LOCALE?.trim().toLowerCase();
  const tag = choice === 'auto' ? env.LC_ALL || env.LC_MESSAGES || env.LANG : choice;
  return /^en(?:$|[-_.@])/i.test(tag || '') ? 'en' : 'zh-CN';
}

export const locale = resolveLocale(process.env);
export const ui = (zh: string, en: string) => locale === 'en' ? en : zh;
export const uiSuffix = ui('', '.en');
