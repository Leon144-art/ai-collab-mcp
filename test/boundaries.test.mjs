import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cliEnvironment } from '../.test-dist/cli-environment.js';
import { diagnostic } from '../.test-dist/diagnostics.js';
import { CliEfforts } from '../.test-dist/effort.js';
import { Manager } from '../.test-dist/manager.js';
import { fixturePolicy } from './fixtures/model-policy.mjs';

test('login, proxy and certificates stay available without unrelated host credentials', async () => {
  const host = {
    DEEPSEEK_API_KEY: 'dsh-fixture', PATH: '/tools', HOME: '/test', HTTPS_PROXY: 'https://proxy.example', no_proxy: 'localhost',
    SSL_CERT_FILE: 'roots.pem', NODE_EXTRA_CA_CERTS: 'company.pem',
    CODEX_HOME: 'codex-dir', OPENAI_API_KEY: 'codex-key', CLAUDE_CONFIG_DIR: 'claude-dir',
    CLAUDE_CODE_OAUTH_TOKEN: 'oauth', ANTHROPIC_AUTH_TOKEN: 'gateway', AGY_CONFIG_DIR: 'agy-dir',
    GOOGLE_APPLICATION_CREDENTIALS: 'google-file', GEMINI_API_KEY: 'gemini-key',
    AWS_SECRET_ACCESS_KEY: 'aws', GITHUB_TOKEN: 'other', SSH_AUTH_SOCK: 'other', NODE_OPTIONS: 'other',
    CUSTOM_LOGIN: 'custom', AI_COLLAB_AGY_ENV_PASS: ' CUSTOM_LOGIN,*,AI_COLLAB_STATE_DIR',
    AI_COLLAB_STATE_DIR: '/private', AI_COLLAB_MODEL_POLICY_FILE: '/private/policy',
  };
  const common = ['PATH','HOME','HTTPS_PROXY','no_proxy','SSL_CERT_FILE','NODE_EXTRA_CA_CERTS'];
  for (const [provider, specific] of Object.entries({
    dsh: ['DEEPSEEK_API_KEY'],
    codex: ['CODEX_HOME','OPENAI_API_KEY'],
    claude: ['CLAUDE_CONFIG_DIR','CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_AUTH_TOKEN'],
    antigravity: ['AGY_CONFIG_DIR','GOOGLE_APPLICATION_CREDENTIALS','GEMINI_API_KEY','CUSTOM_LOGIN'],
  })) {
    const worker = cliEnvironment(provider, host, true);
    const expected = Object.fromEntries([...common,...specific].map(k => [k, host[k]]));
    assert.deepEqual({...worker}, provider === 'antigravity' ? {...expected,AI_COLLAB_AGY_ENV_PASS:host.AI_COLLAB_AGY_ENV_PASS} : expected);
    const cli = cliEnvironment(provider, worker);
    assert.deepEqual({...cli}, {...expected,AI_COLLAB_CHILD:'1'});
    if (provider !== 'codex' && provider !== 'dsh') {
      const probe = new CliEfforts(host, async (_, env) => {
        assert.deepEqual(env, cli);
        return '--effort (quick|deep)';
      });
      assert.deepEqual(await probe.get(provider), ['quick','deep']);
    }
  }
  assert.equal(cliEnvironment('claude', {...host,CLAUDE_CODE_USE_BEDROCK:'1'}).AWS_SECRET_ACCESS_KEY,'aws');
  assert.equal(cliEnvironment('claude', {...host,CLAUDE_CODE_USE_VERTEX:'1'}).GOOGLE_APPLICATION_CREDENTIALS,'google-file');
});

test('diagnostics hide labelled credentials, URLs and long or coloured secrets', () => {
  const report = diagnostic([
    'HTTP 401', 'Authorization: Bearer DO_NOT_COPY', 'https://user:DO_NOT_COPY@proxy.example',
    '{"refresh_token":"DO_NOT_COPY"}', 'OPENAI_API_KEY=DO_NOT_COPY', 'AWS_SECRET_ACCESS_KEY=DO_NOT_COPY',
    '--password DO_NOT_COPY', '\x1b[33mapi_key\x1b[0m: DO_NOT_COPY',
    '-----BEGIN PRIVATE KEY-----\nDO_NOT_COPY\n-----END PRIVATE KEY-----',
  ].join('\n'));
  assert.match(report,/401/);
  assert.match(report,/proxy\.example/);
  assert.doesNotMatch(report,/DO_NOT_COPY/);
  assert.doesNotMatch(diagnostic('token='+'DO_NOT_COPY'.repeat(2000)),/DO_NOT_COPY/);
  assert.equal(diagnostic(new Error('missing config.toml')), 'missing config.toml');
});

test('worker launches, resumes and saves safe diagnostics without rewriting ordinary answers', async t => {
  const root = await mkdtemp(join(tmpdir(),'aic-boundaries-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const fixture = resolve('test/fixtures/fake-provider.mjs');
  const variables = {
    AI_COLLAB_CODEX_ENV_PASS:'AIC_CUSTOM_LOGIN', AIC_CUSTOM_LOGIN:'on', AIC_UNRELATED:'other',
    AGY_CONFIG_DIR:root, CLAUDE_CONFIG_DIR:root, CODEX_HOME:root,
  };
  for (const [key,value] of Object.entries(variables)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const manager = new Manager({
    stateDir: join(root,'state'), modelPolicyPath: await fixturePolicy(root), maxConcurrent:2,
    codexBin:fixture, claudeBin:fixture, antigravityBin:fixture,
  });
  const finish = async promise => manager.get((await promise).task_id,undefined,undefined,0,true,undefined,undefined,{untilDone:true});
  const run = (provider,prompt) => finish(manager.start({provider,prompt,cwd:root,model:'fixture-model',inherit_model_config:false}));
  const check = async task => {
    assert.equal(task.status,'failed');
    assert.match(task.error,/401/);
    assert.doesNotMatch(JSON.stringify(task),/DO_NOT_COPY/);
    for (const file of [join(manager.store.path(task.task_id),'task.json'), task.record_path]) {
      assert.doesNotMatch(await readFile(file,'utf8'),/DO_NOT_COPY/);
    }
  };
  const first = await run('codex','SCOPED_ENV_FIXTURE');
  assert.equal(first.result,'fixture:SCOPED_ENV_FIXTURE');
  const next = await finish(manager.continue({task_id:first.task_id,prompt:'SCOPED_ENV_FIXTURE'}));
  assert.equal(next.result,first.result);
  await check(await run('codex','DIAGNOSTIC_FIXTURE'));
  await check(await run('claude','DIAGNOSTIC_FIXTURE'));
  const normal = await run('codex','sample API_KEY=example only');
  assert.equal(normal.result,'fixture:sample API_KEY=example only');
});
