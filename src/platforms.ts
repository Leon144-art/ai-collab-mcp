import type { TaskCapability } from './task-capabilities.js';
import type { SessionPolicy } from './types.js';

type Enforcement = 'none' | 'native_tool' | 'native_sandbox';
type Verification = 'tested' | 'configured_not_tested' | 'not_integrated';

interface ReadBoundary {
  enforcement: Enforcement;
  verification: Verification;
  scope: string;
  note: string;
}

export interface PlatformDescription {
  adapter: string;
  live_session?: { transport: string; new_sessions: string; sidebar: string; live_input: string };
  native_view?: { surface: string; platforms: readonly NodeJS.Platform[] };
  last_checked: { version: string; date: string; os: string };
  sessions: { resumable: Verification; single_use: Verification; control_operations: readonly string[] };
  file_read_boundary: ReadBoundary;
  per_file_allowlist: { enforcement: Enforcement; verification: Verification };
  prompt_file_requests: 'instruction_only';
  optional_task_capabilities: readonly TaskCapability[];
  execution_hint: string;
}

// Registry of integrated adapters, not a live installation/authentication probe.
// CLI arguments stay in the adapter; collaboration policy consumes these descriptions.
const platforms = {
  codex: {
    adapter: 'official Codex CLI',
    live_session: { transport: 'app-server', new_sessions: 'native + resumable', sidebar: '协作', live_input: 'turn/steer' },
    last_checked: { version: '0.172.0', date: '2026-11-29', os: 'darwin' },
    sessions: { resumable: 'tested', single_use: 'tested', control_operations: ['compact'] },
    file_read_boundary: {
      enforcement: 'none', verification: 'not_integrated', scope: 'not_limited_to_cwd',
      note: '当前适配器的 read-only 限制写入，不是读取白名单。原生路径级读取权限尚未接入。',
    },
    per_file_allowlist: { enforcement: 'none', verification: 'not_integrated' },
    prompt_file_requests: 'instruction_only',
    optional_task_capabilities: ['web_search', 'shell'],
    execution_hint: '按 access 使用原生命令 sandbox；native 模式的外部 MCP/hooks 可能在 sandbox 外执行。',
  },
  claude: {
    adapter: 'official Claude Code CLI',
    last_checked: { version: '2.1.332', date: '2026-11-29', os: 'darwin' },
    sessions: { resumable: 'tested', single_use: 'tested', control_operations: ['compact'] },
    file_read_boundary: {
      enforcement: 'native_tool', verification: 'configured_not_tested', scope: 'working_directories_and_some_internal_files',
      note: '已启用 restricted 的原生文件工具目录约束，越界拒读尚未专项实测；不是所有进程的 OS 级隔离。',
    },
    per_file_allowlist: { enforcement: 'none', verification: 'not_integrated' },
    prompt_file_requests: 'instruction_only',
    optional_task_capabilities: ['web_search', 'web_fetch', 'shell'],
    execution_hint: '新任务默认开放文件工具、WebSearch 和 WebFetch；Bash 需单独开启。外部 MCP 和递归委派仍关闭。shell 的原生读取范围宽于文件工具，不能当作目录读取白名单。',
  },
  antigravity: {
    adapter: 'official Antigravity CLI (agy)',
    native_view: { surface: 'Terminal.app', platforms: ['darwin'] },
    last_checked: { version: '1.6.3', date: '2026-12-23', os: 'darwin' },
    sessions: { resumable: 'tested', single_use: 'not_integrated', control_operations: [] },
    file_read_boundary: {
      enforcement: 'none', verification: 'not_integrated', scope: 'not_limited_to_cwd',
      note: 'agy headless 未提供仅限 cwd 的原生文件读取白名单；read-only 通过 permissions.deny 拒绝文件写入与沙箱内写操作，不构成读取白名单。',
    },
    per_file_allowlist: { enforcement: 'none', verification: 'not_integrated' },
    prompt_file_requests: 'instruction_only',
    optional_task_capabilities: ['web_fetch', 'shell'],
    execution_hint: '默认以 --no-server 与 stream-json 运行。macOS 可选 view="native" 在系统终端旁看，需已信任的项目或空目录。两种方式共用模型与工具权限。clean 仍可能加载全局或工作区规则与 hooks。默认开放网页读取；web:false 拒绝 read_url，无法保证禁用独立搜索。web_fetch 与 shell 不可同时开启（read_url(*) 会同时放开沙箱出网）。原生单次模式和手动压缩未接入。',
  },
  dsh: {
    adapter:'DeepSeek Harness headless JSON',
    last_checked:{version:'0.3.0-rc.5',date:'2026-12-26',os:'darwin'},
    sessions:{resumable:'tested',single_use:'not_integrated',control_operations:[]},
    file_read_boundary:{enforcement:'none',verification:'not_integrated',scope:'not_limited_to_cwd',note:'Native read-only preset does not isolate file reads.'},
    per_file_allowlist:{enforcement:'none',verification:'not_integrated'},prompt_file_requests:'instruction_only',
    optional_task_capabilities:[],execution_hint:'DSH headless read-only, approval never. Native profile and file reads apply. No verified file allowlist.',
  },
} satisfies Record<string, PlatformDescription>;

export type Provider = keyof typeof platforms;
export const providerIds = Object.keys(platforms) as [Provider, ...Provider[]];
export const enforcementLegend = {
  none: '当前能力没有对应的底层限制。',
  instruction_only: '仅是给模型的要求，不能作为强制禁读。',
  native_tool: '由平台文件工具实施约束，不等同 OS 级隔离。',
  native_sandbox: '由原生进程 sandbox 约束；仍须核实它具体限制读取还是写入。',
  tested: '在 last_checked 记录的环境中验证过。',
  configured_not_tested: '已传入原生约束参数，相关拒绝行为尚未实测。',
  not_integrated: '当前适配器未接入，不能作为可用的强制限制。',
};

export function platformDescription(provider: Provider): PlatformDescription {
  if (!Object.hasOwn(platforms, provider)) throw new Error(`No registered platform adapter: ${provider}`);
  return platforms[provider];
}

export function assertNativeView(provider: Provider, platform = process.platform) {
  const view = platformDescription(provider).native_view;
  if (!view?.platforms.includes(platform)) {
    throw new Error(`Native view is not integrated for ${provider} on ${platform}. Use view:true for the read-only page or false for background execution.`);
  }
}

export function assertSessionPolicy(provider: Provider, policy: SessionPolicy = 'resumable') {
  const sessions = platformDescription(provider).sessions;
  if (sessions[policy === 'single-use' ? 'single_use' : 'resumable'] === 'not_integrated') {
    throw new Error(`${provider} session policy is not integrated: ${policy}`);
  }
}

export function assertReadBoundary(provider: Provider, required = false): void {
  const boundary = platformDescription(provider).file_read_boundary;
  if (required && (boundary.enforcement === 'none' || boundary.verification !== 'tested')) {
    throw new Error(`A verified native file-read boundary is required, but ${provider} is ${boundary.verification} (${boundary.enforcement}). An instruction-only substitute is not allowed.`);
  }
}
