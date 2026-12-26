import { readFile } from 'node:fs/promises';
import { automatic, currentLocale } from './locale.js';

// Only a resource read loads HTML. All variants share the same offline
// Markdown, math and font payload. No per-session cache.
export async function cardResource(replay = false, base = import.meta.url) {
  const read = (name: string) => readFile(new URL(name, base), 'utf8');
  const locale = currentLocale();
  const suffix = automatic ? '.auto' : locale === 'en' ? '.en' : '';
  const [template, engines, parts] = await Promise.all([
    read((automatic && replay ? './replay' : './card') + suffix + '.html'), read('./card-renderer.json'),
    replay && !automatic ? read('./replay-parts' + suffix + '.json') : undefined,
  ]);
  const slots: Record<string, string> = JSON.parse(engines);
  if (parts) {
    const { navigation, client } = JSON.parse(parts);
    slots['<!-- replay-navigation -->'] = navigation;
    slots['/* replay-client */'] = client;
  }
  const page = automatic && locale === 'en' ? template.replace('<html lang="zh-CN">', '<html lang="en">') : template;
  return page.replace(/<!-- replay-navigation -->|\/\* (?:inline-[\w-]+|replay-client) \*\//g, key => slots[key] ?? key);
}
