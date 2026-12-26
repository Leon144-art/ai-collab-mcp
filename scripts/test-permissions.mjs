import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [group = 'card', filter] = process.argv.slice(2);
const suites = { card: 'card-approvals', policy: 'permissions', ui: 'send-grace' };
if (!Object.hasOwn(suites, group) || process.argv.length > 4) {
  console.error('Usage: npm run test:permissions -- [card|policy|ui] [name-pattern]');
  process.exit(1);
}
function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const text = result.stdout + result.stderr;
  if (result.status !== 0) { console.error(text.trim()); process.exit(1); }
  return text;
}

// Only backend cases consume .test-dist. Never rebuild the running MCP in dist.
if (group !== 'ui') run(['node_modules/typescript/bin/tsc', '--incremental', '--tsBuildInfoFile', '.test-dist/permission.tsbuildinfo']);
const pattern = filter ?? (group === 'ui' ? 'permission dialog' : undefined);
const out = run(['--test','--test-reporter=tap', ...(pattern ? ['--test-name-pattern',pattern] : []), 'test/' + suites[group] + '.test.mjs']);
const count = Number(out.match(/^# pass (\d+)$/m)?.[1]);
if (!count || !/^ok \d+ - (?!test\/)/m.test(out)) { console.error('No matching permission tests.'); process.exit(1); }
console.log(`${group}: ${count} passed (${Math.round(Number(out.match(/^# duration_ms ([\d.]+)$/m)?.[1]))} ms)`);
