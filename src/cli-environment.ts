import type { Provider } from './platforms.js';
import { modelEnvironmentKeys } from './types.js';

// Keep the OS login, executable search path, locale and transport settings.
// Never forward arbitrary MCP host variables or shell startup overrides.
const common = new Set([
  'HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'TZ',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_TIME', 'LC_NUMERIC',
  'TERM', 'COLORTERM', 'NO_COLOR', 'COLUMNS', 'LINES',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY', 'SECURITYSESSIONID',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'NODE_USE_ENV_PROXY', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
]);
const google = ['GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT', 'CLOUDSDK_CONFIG'];
const scoped = {
  dsh: new Set(['DEEPSEEK_API_KEY']),
  codex: new Set(['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
    'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'OPENAI_ORGANIZATION', 'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT']),
  claude: new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', ...modelEnvironmentKeys,
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING']),
  antigravity: new Set(['AGY_CONFIG_DIR', 'AGY_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
    'GOOGLE_GENAI_USE_VERTEXAI', ...google]),
} satisfies Record<Provider, Set<string>>;
const bedrock = ['AWS_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK'];
const extension = { dsh: 'AI_COLLAB_DSH_ENV_PASS', codex: 'AI_COLLAB_CODEX_ENV_PASS', claude: 'AI_COLLAB_CLAUDE_ENV_PASS',
  antigravity: 'AI_COLLAB_AGY_ENV_PASS' } satisfies Record<Provider, string>;

export function cliEnvironment(provider: Provider, source: NodeJS.ProcessEnv = process.env, worker = false) {
  const env: NodeJS.ProcessEnv = Object.create(null);
  // Probe callers may supply only a config directory and binary override.
  if (source.PATH === undefined && process.env.PATH) env.PATH = process.env.PATH;
  const extra = extension[provider];
  const copy = (key: string) => {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  };
  for (const key of Object.keys(source)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (common.has(name) || scoped[provider].has(name) || /^(http|https|all|no)_proxy$/.test(key)) copy(key);
  }
  if (provider === 'claude') {
    if (source.CLAUDE_CODE_USE_BEDROCK === '1') bedrock.forEach(copy);
    if (source.CLAUDE_CODE_USE_VERTEX === '1') [...google, 'ANTHROPIC_VERTEX_PROJECT_ID', 'CLOUD_ML_REGION'].forEach(copy);
    if (source.CLAUDE_CODE_USE_FOUNDRY === '1') ['ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_RESOURCE', 'ANTHROPIC_FOUNDRY_BASE_URL'].forEach(copy);
  }
  // Only the MCP host selects additional names. No task parameter or wildcard.
  if (source[extra]) {
    if (worker) copy(extra);
    for (const key of source[extra].split(',')) {
      const name = key.trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^AI_COLLAB_/i.test(name)) copy(name);
    }
  }
  if (!worker) env.AI_COLLAB_CHILD = '1';
  return env;
}
