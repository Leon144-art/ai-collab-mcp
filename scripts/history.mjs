import { cleanup, Store } from '../dist/history.js';
import { settingsFromEnv } from '../dist/records.js';

try {
  const args = process.argv.slice(2);
  if (process.env.AI_COLLAB_CHILD === '1') throw new Error('History maintenance is unavailable inside a collaboration worker.');
  if (args.length !== 1 && args.length !== 3) throw new Error('Usage: node scripts/history.mjs <conversation-id> [--archive|--delete <confirmation>]');
  const { stateDir, conversationsDir } = settingsFromEnv();
  console.log(JSON.stringify(await cleanup(new Store(stateDir, conversationsDir), ...args), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
