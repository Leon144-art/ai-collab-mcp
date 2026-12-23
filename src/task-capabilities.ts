import { platformDescription } from './platforms.js';
import type { Access, Provider, Task } from './types.js';

export const taskCapabilityIds = ['web_search', 'web_fetch', 'shell'] as const;
export type TaskCapability = typeof taskCapabilityIds[number];

export function validateTaskCapabilities(provider: Provider, capabilities: readonly TaskCapability[] = [], domains: readonly string[] = []) {
  const supported = platformDescription(provider).optional_task_capabilities;
  for (const capability of capabilities) {
    if (!supported.includes(capability)) throw new Error(`${provider} task capability is not integrated: ${capability}`);
  }
  if (domains.length && (provider !== 'claude' || !capabilities.includes('shell'))) throw new Error('shell_network_domains requires the Claude shell capability.');
  for (const domain of domains) {
    const [host, rawPort, extra] = domain.split(':');
    const labels = host!.replace(/^\*\./, '').split('.');
    if (domain.length > 253 || extra !== undefined || (rawPort !== undefined && !/^[0-9]{1,5}$/.test(rawPort))
      || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
      throw new Error('Invalid shell network domain: ' + domain);
    }
    const port = rawPort === undefined ? undefined : Number(rawPort);
    if (port !== undefined && (port < 1 || port > 65535)) throw new Error('Invalid shell network port.');
  }
  return { capabilities: [...new Set(capabilities)], shellNetworkDomains: [...new Set(domains.map(domain => domain.toLowerCase()))] };
}

const webNote = 'Optional per task. Native availability and service access still apply. Independent of workspace writes.';
const claudeWeb = { verification: 'native_tool_exposure_tested_service_not_called', note: webNote };
const codexVerification = 'cli_format_checked_native_tool_run_not_tested';
const capabilityInfo: Record<Provider, Partial<Record<TaskCapability, Record<string, unknown>>>> = {
  codex: {
    web_search: { tool: 'live web_search', verification: codexVerification, note: webNote },
    shell: { baseline: 'already_present_in_native_exec', enforcement: 'native_sandbox', verification: codexVerification,
      note: 'Existing native exec sandbox. Command network allowlists are not integrated.' },
  },
  claude: {
    web_search: { ...claudeWeb, tool: 'WebSearch' },
    web_fetch: { ...claudeWeb, tool: 'WebFetch' },
    shell: { baseline: 'off_by_default', enforcement: 'native_sandbox', verification: 'native_sandbox_tested_with_local_mock_api',
      options: { shell_network_domains: 'optional domains, wildcard subdomains and ports. Empty denies command network' },
      note: 'Native sandbox required. No unsandboxed retry. Read-only denies workspace writes, with native temporary/runtime writes retained. Shell reads have wider native scope than file tools. Command network uses shell_network_domains, independently of web tools.' },
  },
};

export function describeTaskCapability(provider: Provider, capability: TaskCapability) {
  const info = capabilityInfo[provider]?.[capability];
  if (!info || !platformDescription(provider).optional_task_capabilities.includes(capability)) {
    return { provider, capability, implementation: 'not_integrated', verification: 'not_integrated' };
  }
  return { provider, capability, implementation: 'integrated', ...info,
    ...(provider === 'claude' ? { last_checked: { version: '2.1.332', date: '2026-12-02', os: 'darwin' } } : {}) };
}

export function claudeTaskTools(task: Pick<Task, 'access' | 'capabilities'>) {
  const tools = ['Read', 'Glob', 'Grep'];
  if (task.access === 'workspace-write') tools.push('Edit', 'Write');
  for (const capability of task.capabilities ?? []) tools.push({ web_search: 'WebSearch', web_fetch: 'WebFetch', shell: 'Bash' }[capability]);
  return tools;
}

export function claudeShellSettings(access: Access, cwd: string, domains: string[]) {
  return { sandbox: {
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
    excludedCommands: [],
    // Native Bash writes its cwd marker after every command; denying all writes falsely fails successful commands.
    filesystem: { disabled: false, ...(access === 'read-only' ? { denyWrite: [cwd] } : {}) },
    network: { strictAllowlist: true, allowedDomains: domains, deniedDomains: domains.length ? [] : ['*'], allowAllUnixSockets: false, allowLocalBinding: false },
  } };
}
