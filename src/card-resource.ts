import { readFile } from 'node:fs/promises';
import { uiSuffix } from './locale.js';

// Only a resource read loads HTML. Both languages and both entry points use
// the same offline Markdown, math and font payload. No per-session cache.
export async function cardResource(replay = false, base = import.meta.url) {
  const read = (name: string) => readFile(new URL(name, base), 'utf8');
  const [template, engines, parts] = await Promise.all([
    read('./card' + uiSuffix + '.html'), read('./card-renderer.json'),
    replay ? read('./replay-parts' + uiSuffix + '.json') : undefined,
  ]);
  const slots: Record<string, string> = JSON.parse(engines);
  if (parts) {
    const { navigation, client } = JSON.parse(parts);
    slots['<!-- replay-navigation -->'] = navigation;
    slots['/* replay-client */'] = client;
  }
  return template.replace(/<!-- replay-navigation -->|\/\* (?:inline-[\w-]+|replay-client) \*\//g, key => slots[key] ?? key);
}
