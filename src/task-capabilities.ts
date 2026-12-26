import { platformDescription } from './platforms.js';
import type { Provider, Task } from './types.js';

export const taskCapabilityIds = ['web_search', 'web_fetch', 'shell'] as const;
export type TaskCapability = typeof taskCapabilityIds[number];

const isWeb = (id: TaskCapability) => id === 'web_search' || id === 'web_fetch';

// Resolve once when launching a turn. A stored empty list and a missing list on
// a legacy continuation both stay restricted unless the caller opts in.
export function resolveCapabilities(provider: Provider, requested?: readonly TaskCapability[],
  web?: boolean, inherited?: readonly TaskCapability[]) {
  const base = requested ?? inherited;
  if (web === undefined && base !== undefined) return base;
  if (requested?.some(isWeb)) throw new Error('Choose web or explicit web capabilities, not both.');
  const other = base?.filter(id => !isWeb(id)) ?? [];
  if (web === false) return other;
  return [...other, ...platformDescription(provider).optional_task_capabilities.filter(isWeb)];
}

// Keep effective permissions on the turn for execution and display. Storing the
// baseline on overrides avoids a history walk, even after consecutive overrides.
export function turnPermissions(provider: Provider, input: {
  capabilities?: TaskCapability[]; web?: boolean; shell_network_domains?: string[];
}, parent?: Task, limits?: { shell?: boolean; web_tools?: boolean }) {
  const prior = parent?.resumePermissions ?? parent;
  const inherited = prior ? prior.capabilities ?? [] : undefined;
  let base = resolveCapabilities(provider, input.capabilities, undefined, inherited);
  if (limits) {
    if (limits.web_tools === false && (input.web || input.capabilities?.some(isWeb))) {
      throw new Error('Permission denied by user policy: web_tools.');
    }
    if (limits.shell === false && (input.capabilities?.includes('shell') || input.shell_network_domains?.length)) {
      throw new Error('Permission denied by user policy: shell.');
    }
    // Narrow implicit defaults and old sessions, but never silently drop an explicit request.
    base = base.filter(id => id === 'shell' ? limits.shell !== false : limits.web_tools !== false);
  }
  const domains = input.shell_network_domains ?? (base.includes('shell') ? prior?.shellNetworkDomains : undefined);
  const session = validateTaskCapabilities(provider, base, domains);
  if (input.web === undefined) return session;
  const current = resolveCapabilities(provider, input.capabilities, input.web, base);
  const activeDomains = input.web ? domains : input.shell_network_domains;
  return { ...validateTaskCapabilities(provider, current, activeDomains, input.web), resumePermissions: session };
}

export function validateTaskCapabilities(provider: Provider, capabilities: readonly TaskCapability[] = [], domains: readonly string[] = [], web?: boolean) {
  if (provider === "dsh" && web) throw new Error("DSH does not support web tools.");
  if (web === false && domains.length) throw new Error('web:false conflicts with shell_network_domains.');
  const supported = platformDescription(provider).optional_task_capabilities;
  for (const capability of capabilities) {
    if (!supported.includes(capability)) throw new Error(`${provider} task capability is not integrated: ${capability}`);
  }
  if (domains.length && (provider !== 'claude' || !capabilities.includes('shell'))) throw new Error('shell_network_domains requires the Claude shell capability.');
  if (provider === 'antigravity' && capabilities.includes('shell') && capabilities.includes('web_fetch')) {
    throw new Error('antigravity cannot combine shell and web_fetch without widening sandboxed shell network access (read_url(*) applies to both).');
  }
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

const webNote = 'On by default for new tasks. Native availability and service access still apply. Independent of workspace writes.';
const claudeWeb = { verification: 'native_tool_exposure_tested_service_not_called', note: webNote };
const codexVerification = 'cli_format_checked_native_tool_run_not_tested';
const capabilityInfo: Record<Provider, Partial<Record<TaskCapability, Record<string, unknown>>>> = {
  dsh: {},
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
  antigravity: {
    web_fetch: { tool: 'read_url_content', verification: 'configured_not_tested',
      note: 'Default allow read_url(*); web:false denies URL reads. Native search_web is not controlled by this rule. Cannot be combined with shell because read_url(*) also opens sandboxed shell outbound networking.' },
    shell: { baseline: 'off_by_default', enforcement: 'native_sandbox', verification: 'tested',
      note: 'Uses --sandbox with enableTerminalSandbox and toolPermission=proceed-in-sandbox. Read-only write denial in cwd verified on macOS Seatbelt with write_file(*) deny. Outbound command network is denied by default (read_url(*) denied); shell_network_domains is not integrated.' },
  },
};

const capabilityLastChecked: Partial<Record<Provider, { version: string; date: string; os: string }>> = {
  claude: { version: '2.1.332', date: '2026-12-02', os: 'darwin' },
  antigravity: { version: '1.6.3', date: '2026-12-23', os: 'darwin' },
};

export function hasBaselineShell(provider: Provider) {
  return capabilityInfo[provider]?.shell?.baseline === 'already_present_in_native_exec';
}

export function describeTaskCapability(provider: Provider, capability: TaskCapability) {
  const info = capabilityInfo[provider]?.[capability];
  if (!info || !platformDescription(provider).optional_task_capabilities.includes(capability)) {
    return { provider, capability, implementation: 'not_integrated', verification: 'not_integrated' };
  }
  const checked = capabilityLastChecked[provider];
  return { provider, capability, implementation: 'integrated', ...info,
    ...(checked ? { last_checked: checked } : {}) };
}
