# 工具与配置参考

[English](../reference.md) | **简体中文**

[快速开始](../../README.zh-CN.md) · [接入客户端](#接入客户端) · [接收平台](#接收平台) · [模型开关](#模型开关) · [对话工具](#对话工具) · [权限](#上下文和权限) · [会话与记录](#会话历史与用量) · [查看协作](#查看问答记录) · [用户介入](#用户交互入口) · [状态与恢复](#状态并发与恢复)

先在发起协作的客户端注册 MCP 服务，再选择执行任务的接收平台。比如在 Antigravity 里请 Codex 审查代码，客户端配置用 `antigravity`，任务的 `provider` 用 `codex`。同一平台可以在不同任务里承担不同角色。

示例中的平台和模型仅用于说明参数。源码路径相对仓库根目录。

## 接入客户端

在安装目录按发起客户端选择一行。命令只打印带 Node 和服务入口绝对路径的配置片段。仅合并 `ai-collab` 条目，保留其他服务。表中客户端名称链接到手动配置模板。

| 发起客户端 | 生成配置 | 合并位置 |
| --- | --- | --- |
| [Codex](../../examples/codex.toml) | `node scripts/client-config.mjs codex` | `mcp_servers.ai-collab` |
| [Claude Code](../../examples/claude-mcp.json) | `node scripts/client-config.mjs claude` | `mcpServers.ai-collab` |
| [Antigravity](../../examples/antigravity-mcp.json) | `node scripts/client-config.mjs antigravity` | `mcpServers.ai-collab` |
| [DeepSeek Harness](../../examples/dsh-mcp.json) | `node scripts/client-config.mjs dsh` | 将 `servers.ai-collab` 合入 `mcp-manager.config.servers` |

也可以从 Claude Code 临时加载示例，启动新会话：

```bash
claude --mcp-config /absolute/path/to/local-claude-mcp.json
```

项目提供 `plugin.json` 和 `mcp.json`，也提供 Antigravity 原生的 `mcp_config.json`。加载器选用其中一种服务声明，已手动接入时无需重复注册。普通 MCP 接入不需要安装插件。`${PLUGIN_ROOT}` 的展开取决于插件宿主，直接注册 MCP 时使用示例中的绝对路径。

重新加载服务，核对[七个对话工具](#对话工具)。[页面内部工具](#页面内部工具)由客户端调用，数量随宿主能力和本地设置而变。共用状态目录和[历史空间](#历史空间与单会话清理)的客户端可以查看同一批记录。

### 界面语言

每个 MCP 服务可以单独选择语言。设置覆盖工具标题、内嵌卡片、侧栏回看、本地网页、交互控件和接入已有会话的确认框。插件也使用同一服务。对话原文、文件名、工具输出和上游错误保留原样。语言设置不改变模型选择、Codex 原生会话分组或已保存的记录。

| `AI_COLLAB_LOCALE` | 显示效果 |
| --- | --- |
| 不设置或 `auto`（默认） | 优先跟随客户端的界面语言，拿不到时跟随系统。 |
| `en` | 固定英文，侧栏入口为 **Collaboration history**。 |
| `zh-CN` | 固定简体中文，侧栏入口为「协作回看」。 |

工具标题和侧栏入口使用客户端在连接时提供的语言。客户端也可以为单次请求指定语言。卡片和回看页在打开时还会读取宿主提供的界面语言。如果宿主到这时才提供，侧栏入口可能仍使用系统语言。本地网页沿用打开它的请求所用的语言。单独运行 `npm run interact` 时，交互页使用启动它的环境。

服务依次检查 `LC_ALL`、`LC_MESSAGES` 和 `LANG`，取第一个非空值。三者都没有时使用运行时的默认语言。`en_US.UTF-8` 等英文标记显示为英文，中文标记显示为简体中文。客户端语言不受支持时跟随系统，系统语言也不受支持时使用简体中文。

初次接入时，在配置命令末尾加上语言，例如 `node scripts/client-config.mjs antigravity en`。`codex`、`claude`、`dsh` 也支持同样的参数。命令只打印配置片段，不写客户端设置。

已接入时，只需在 `ai-collab` 服务的 `env` 里增加该变量。Codex 的 TOML 配置在 `[mcp_servers.ai-collab.env]` 下添加 `AI_COLLAB_LOCALE = "en"`。JSON 配置在已有的 `env` 对象中加入 `"AI_COLLAB_LOCALE": "en"`，保留其他变量。重载 MCP 服务后，打开新卡片或重新打开侧栏入口。已打开的页面保留原语言。单独启动本人交互页时，POSIX 终端可运行 `AI_COLLAB_LOCALE=en npm run interact -- <task_id>`。

不同语言的服务可以共用同一份历史。只读网页在同一语言内复用。切换语言不会启动模型。

### 从 Antigravity 发起 Codex 协作

在 Antigravity 中按[接入客户端](#接入客户端)合并 `node scripts/client-config.mjs antigravity` 输出的配置。接收任务的是 Codex，运行 MCP 服务的机器需要安装并登录 Codex CLI。由用户按[模型开关](#模型开关)放行目标型号，再用 `get_collaboration_guidance({"topic":"targets","recipient":"codex"})` 核对许可。Antigravity App 可隐藏仅供页面调用的工具，CLI 仍可能列出这些工具。请勿从对话直接调用页面内部接口。支持独立入口的 App 可在 [Plugins → 协作回看](antigravity-replay.md) 选择公开历史。

用户要求在对话里查看评审时，发起方可用以下参数调用 [`start_task`](#start_task)。将占位符换成用户选定的型号和实际项目目录。

```json
{
  "provider": "codex",
  "model": "<已许可的 Codex 型号>",
  "cwd": "/absolute/path/to/project",
  "prompt": "只读评审当前项目的改动，列出问题、依据和修改建议。",
  "access": "read-only",
  "view": "inline"
}
```

收到任务 ID 后，按[内嵌协作卡片](#内嵌协作卡片)挂载并查看进度。发起方用 [`get_task`](#get_task) 取回正式回答，再向用户汇总。需要追问时用 [`continue_task`](#continue_task) 续接原会话。

## 接收平台

[Codex](#codex) · [Claude Code](#claude-code) · [Antigravity](#antigravity) · [DeepSeek Harness](#deepseek-harness)

任务的 `provider` 决定使用哪个原生 CLI。只需安装并登录要调用的 CLI。宿主无法在 `PATH` 中找到它时，通过[环境变量](#状态并发与恢复)指定绝对路径。注册客户端不会自动放行接收模型，首次调用前请检查[模型开关](#模型开关)。

### Codex

使用 `provider:"codex"`。默认通过 `codex exec` 运行。需要一次性会话时可选 `single-use`。已有空闲会话可通过[指定已有会话](#指定已有会话)接入。

#### Codex 原生协作

新建任务同时指定 `provider:"codex"`、`context_mode:"native"` 并保留默认的 `session_policy:"resumable"`，就会使用 [Codex App Server](https://learn.chatgpt.com/docs/app-server)。`view` 独立选择卡片、只读页或不展示，不能用 `view:"native"` 切换传输方式。原生上下文会读取本机配置，可能启用外部工具和 hooks。不要仅为了显示侧栏就擅自切换。默认 `clean`、单次任务和原有 `exec` 会话保持原路径。

- **分组**　只给刚创建的原生线程设置标题并移入「协作」。缺少分组时，同一状态目录的并发任务会在独立锁内复核后创建。重名、列表过长或接口不可用时保留任务，不重复启动模型。每次最多查 10 页，每页 100 个分组，侧栏请求共用 3 秒预算。首次任务的 `get_task` 加 `details:true` 可看 `transport`、`sidebar.title`、`sidebar.grouped` 和失败提示。跨进程移动后桌面侧栏可能延迟刷新。
- **命名**　明确给出的 `session_name` 原样使用。否则取提问首行作短标题，双方型号明确且长度允许时附上「发起模型 → 接收模型」。例如「核对图表 · Gemini 4 Hydrogen → GPT-6.3 Astra」。不从附件或参考材料取名，不额外请求模型。续聊不重命名、不重新归组，也不覆盖手动调整。标题会出现在侧栏，敏感任务请明确给出合适的标题。
- **续聊**　每轮只启动一个 stdio 子进程，续聊用同一个原生 ID 和 `excludeTurns:true`，桥接器不回读整段历史。桌面端可能在生成期间提示会话正由另一个应用占用。等待原生连接释放后再从桌面接手，卡片仍可在本轮发送插话。

### Claude Code

使用 `provider:"claude"`。默认通过 `claude` 的安全模式运行，保留本机认证。支持可续聊和一次性会话。需要 Bash 时须显式开放 `shell`。手动压缩可通过 [control_session](#control_session) 指定保留重点。

### Antigravity

使用 `provider:"antigravity"`，本机命令为 `agy`。支持可续聊会话，未接入一次性会话和手动压缩。`web` 控制网页读取，独立搜索和命令联网的限制见[上下文和权限](#上下文和权限)。

#### Antigravity 的原生终端

本机 macOS 与 agy 1.6.3 已验证首轮和续聊。用已选定、已获许可的模型发起任务，增加 `"view": "native"`。MCP 打开系统「终端」旁看同一个交互式 agy 进程。续聊复用该会话的窗口，关掉后，下次原生续聊会重开。窗口只接收画面，关闭窗口不取消任务，停止执行用 `cancel_task`。每轮结束会退出 CLI，保留画面和用于续聊显示的本地连接。窗口为 94 列、32 行，长内容以原生界面可见区域为限，完整问答见本地记录或只读页。

原生模式使用 macOS 自带的 Terminal、osascript、expect 和 nc。首次运行时系统可能要求允许控制「终端」。空目录经核对后可自动确认 agy 的目录信任提示。有内容且尚未受信任的项目需要先在 agy 确认。旁看模式不批准工具授权或登录提示。以 `/`、`!` 开头的交互命令及含终端控制字符的输入会被拒绝。

此适配器通过 [agy 会话级设置](https://antigravity.google/docs/cli/reference/) 指定[状态栏命令](https://antigravity.google/docs/cli/statusline/)，不写入项目 Hooks 或全局配置。它用会话 ID、空闲状态和本轮原生记录核对问题与最终回复。续聊从发送前的记录末尾读取。工具动态直接显示在原生界面，当前不向网页补录工具明细或用量。若需要留存这些明细，启动时选只读页。

### DeepSeek Harness

设置 `provider:"dsh"`。请使用支持 `headless --patch --json` 的 `dsh` 版本，保留构建输出中与 `worker.js` 同目录的 `dsh-readonly.yml`。在 DSH 的 Models 页面为 `deepseek-official` 保存凭据，或在 MCP 服务环境中设置 `DEEPSEEK_API_KEY`。默认仅 DSH 子进程接收该变量。协作任务通过临时配置层启用 DSH 内置的本地凭据插件，已保存的凭据优先于环境变量。此设置不修改全局 headless 配置。若服务进程找不到 `dsh`，请在各发起端的 MCP 环境中设置 `AI_COLLAB_DSH_BIN` 为可执行文件的绝对路径。

由用户在已启用的模型策略的 `models` 中加入 `"dsh": {"deepseek-official/deepseek-flash": true}`。发起时将该 ID 填入 `model`。该别名对应的模型版本可能随平台更新。

DSH 只支持 `clean`、只读、可续聊的任务，不支持网页、命令执行、写入、`effort` 或原生旁看。只读不保证只能读取工作目录。协作监控显示工具状态和最终回复，最近一步的用量不能当作全程总量。

## 模型开关

外部策略文件默认为 `~/.config/ai-collab-mcp/model-policy.json`。服务只读该文件；首次安装时由使用者参考 [策略示例](../../examples/model-policy.json) 创建，运行时不会自动创建、修复或启用。初始总开关为关闭：

```json
{
  "version": 1,
  "enabled": false,
  "models": {
    "dsh": {"deepseek-official/deepseek-flash": false},
    "codex": {"gpt-6.1-sol": true, "gpt-6.2-sol": true},
    "claude": {"claude-opus-5-5": true, "claude-sonnet-5-5": true}
  }
}
```

- 顶层 `enabled: false` 关闭全部模型。手动改为 `true` 后，还须目标模型的值为 `true` 才能调用。
- 某个模型改为 `false` 即单独禁用；未列出的模型也拒绝。条目只代表调用许可，不代表账号实际可用。
- 新任务必须明确选择平台和模型。用户在当前聊天中已明确选定且仍适用时沿用，未确定时由发起方先问。许可清单和本机默认值不代表用户选择。续接复用原模型。新型号需由用户逐个放行。
- 配置缺失、不可读、格式错误时拒绝。新启动、旧会话续接及 worker 真正启动 CLI 前分别检查；不能通过任务参数覆盖。被拒绝后，应由使用者手动调整，AI 不得改文件、换路径或换模型绕过。
- 修改无需重启。运行中的 worker 每约一秒复核一次；禁用或配置失效时终止 CLI 进程组，正常终止无效时两秒后强制结束。已发出的请求和已产生的消耗无法撤回。

`get_collaboration_guidance` 的完整查询及 `models` 主题返回当前开关状态、许可清单及文件位置，不提供修改入口。禁用期间仍可查询历史和取消任务；有历史续接条件但被开关拦截时，`cannot_continue_reason` 为 `model_access_denied`。

这是 MCP 服务端对所选模型的调用限制。同一系统账号下的终端、源码和原生 CLI 仍由其各自权限控制；它不提供系统级隔离，也不能控制平台内部路由或 CLI 辅助请求。原生事件报告未获许可的模型时，worker 会停止进程。

### 用户权限上限

可选。由用户在原有版本 1 策略中添加顶层 `limits`。以下示例只展示新增字段。使用已放行的实际型号替换占位符。

```json
{
  "limits": {
    "global": { "workspace_write": false },
    "providers": { "antigravity": { "shell": false } },
    "models": { "claude": { "MODEL_ID": { "native_context": false, "web_tools": false } } }
  }
}
```

各层均可省略。任意一层的 `false` 都生效，写 `true` 不会解除其他层的限制，也不会授权新模型。未知字段、平台、非布尔值会使整个策略无效。使用 `get_collaboration_guidance` 查询 `topic:"targets"`，已配置上限时可见各已放行型号合并后的限制。旧程序不认识新字段，先升级所有共用该策略的客户端和 worker，再修改策略。

| 字段 | 设为 false 时 |
| --- | --- |
| `workspace_write` | 拒绝工作区写入。可用 `access: "read-only"` 只读续接。 |
| `shell` | 禁止命令工具。Codex 当前内置命令执行无法由本桥接单独关闭，因此拒绝使用 Codex 发起或续接执行。 |
| `web_tools` | 禁止本桥接接入的网页工具。agy 仅控制网址读取，无法保证关闭独立搜索。命令运行的网络权限另计。 |
| `native_context` | 拒绝 `context_mode:"native"`。显示参数 `view:"native"` 独立。 |

显式申请被禁能力会报错。默认和继承的可选工具会自动收窄，收窄后的会话不会因日后放松策略而自行恢复这些工具。权限上限覆盖新建、续接、卡片、本人入口和原生控制。执行时沿用现有的启动检查和运行中复核，撤销正在使用的权限会停止执行。历史查询仍可用。限制作用于桥接传入的权限，原生配置、hooks 及同一系统账号下其他程序的权限仍需独立考虑。

<a id="发起方准备与任务管理"></a>

## 对话工具

[get_collaboration_guidance](#get_collaboration_guidance) · [start_task](#start_task) · [get_task](#get_task) · [continue_task](#continue_task) · [cancel_task](#cancel_task) · [control_session](#control_session) · [show_collaboration](#show_collaboration)

最短路径是 `start_task` 发起任务，再用 `get_task` 取回结果。若启动时已等待并拿到完整回答，可以省去第二次调用。需要追问时才用 `continue_task`。

<a id="get_collaboration_guidance按需"></a>

### get_collaboration_guidance

只想确定可选对象时，查询 `{"topic":"targets"}`。它只读外部开关，返回各平台已放行的模型 ID。可以加 `recipient` 指定平台。需要核对本机变化时使用更具体的查询。

```json
{"topic":"targets","recipient":"codex","include_model_config":true}
```

结果列出已放行型号、本机默认值、默认值是否放行，以及在本机模型配置或缓存中发现的未放行型号。它不探测账号、登录或服务端可用性。发起方根据当前聊天判断用户是否已选定对象。服务端要求明确传入模型，不跨聊天保存“上次选择”。

先了解当前已接入的平台时，空参数查询即可：

```json
{}
```

只查目标平台的能力，不读取使用观察：

```json
{"recipient":"claude"}
```

返回的是已接入适配器清单、简短操作说明和限制的实施／验证状态。它不实时探测安装或登录，不启动 CLI、不联网查询；`last_checked` 标明上次核对的版本、日期和系统。版本变化或能力不确定时，再做针对性核实并更新适配信息。

| 能力说明 | 含义 |
| --- | --- |
| `instruction_only` | 给模型的要求，不能当作底层禁读 |
| `native_tool` | 由平台文件工具限制，须看具体范围 |
| `native_sandbox` | 由原生进程 sandbox 限制，须区分限制读还是写 |
| `tested` | 在记录的版本和系统中验证过 |
| `configured_not_tested` | 已传原生参数，但相关拒绝行为尚未实测 |
| `not_integrated` | 本适配器尚未接入，不能作为已有能力 |

发起方需要参考双方特点或安排信息分发时，提供双方平台：

```json
{"initiator":"codex","recipient":"claude"}
```

返回组织协作的简短规则、平台能力，以及自己和目标的使用观察、来源和确定性标签。只选择与当前任务相关的内容；简单任务或已有足够信息时可直接启动。设置 `include_observations: false` 可跳过观察读取。要求返回观察时需同时提供双方平台。返回内容仅供发起方准备，不会自动保存进任务或传给接收方。

已清楚合作安排、只需某类信息时，设置 `topic`：`targets` 查询获准型号，`observations` 查询双方观察，`models` 查询参数格式和许可策略，`efforts` 需要同时指定 `recipient` 和 `model` 来查询思考强度，`permissions` 只返回平台能力及约束说明，`delivery` 说明结果等待、客户端超时要求和显示默认值。例如：

```json
{"initiator":"codex","recipient":"claude","topic":"observations"}
```

观察文件可选。已有观察保留原文、来源和确定性，其他主题不读取观察。仅 `targets`、`models` 和完整查询支持 `include_model_config:true`，可按需读取本地模型默认值。`topic`、单项 `capability` 和单项 `operation` 互斥；省略这些选择项仍可获取原有完整信息。

能力查询同时提供模型参数格式。需要查看已有模型默认值、按模型保存的设置和本地已知模型时，可显式请求：

```json
{"recipient":"claude","include_model_config":true}
```

该查询只读取白名单模型字段。Antigravity 还会调用 `agy models` 获取型号。查询不读取项目代码，也不发起模型对话。本地记录不能证明当前账号有权使用某个模型。

发起方据此交代自洽的任务、必要材料、范围和具体要求。完整观察和选人理由默认留在准备环节；任务本身需要讨论或校准观察时，可有针对性地提供相关条目。

### start_task

启动一次任务，默认立即返回 `task_id`。按任务选择[接收平台](#接收平台)和[模型参数](#模型参数)。续接外部会话前，请阅读[指定已有会话](#指定已有会话)。

```json
{
  "provider": "claude",
  "cwd": "/absolute/path/to/materials",
  "model": "claude-opus-5-5",
  "prompt": "检查 cwd 中的 derivation.md。返回具体错误、理由及仍需核实的条件。只审查，不修改。"
}
```

必填项是 `provider`、`model`、`cwd`、`prompt`。`cwd` 必须是已存在的绝对目录。默认只读、干净上下文、可恢复会话。`timeout_seconds` 默认 600 秒，范围为 5–3600 秒。每轮需显式发起。

需要防止首轮重复启动时，调用方可在发送前生成一个 UUIDv4，作为 `request_id`。桥接器用其小写形式作为首轮 `task_id`。同一状态目录中已经占用的 ID 会被拒绝，即使正文变化也不会重发。连接断开后用这个 ID 查询 `get_task`。省略时由桥接器随机分配，每次新建独立任务。删除本地状态后无法依赖旧 ID 去重。

通常省略 `session_name`，除 [Codex 原生协作](#codex-原生协作)外，由原生客户端处理会话名称。只读页用首条提问的开头作为预览。用户指定了标题就沿用。需要自拟标题时，简短、自然地说明任务即可，是否写出参与者按需决定。

自定义标题限单行，最多 80 个 UTF-16 码元，会出现在会话列表、本地记录和只读页中，对方也可能看到。可恢复会话首次启动时，Claude Code 使用 `--name`，`codex exec` 和 `agy` 在首条消息前加上 `【主题】`，原生客户端决定最终标题。续聊不重发标题，也不覆盖手动改名。命名不额外调用模型。

启动和续接默认回传 `task_id` 与 `status`，按显示方式附带卡片提示或查看链接等信息。详细参数保存在任务中。

桥接器不设置会话总轮数上限或闲置过期时间，旧记录里的 `maxRounds` 也不再限制续接。每一轮仍需显式调用 `continue_task`，不会自动讨论。并发上限默认 2；满额时明确返回错误，不悄悄排队或重试。

#### 指定已有会话

首次调用 `start_task` 时可传 `resume_session_id`。Codex 和 Antigravity 使用 CLI 可识别的 UUID，DSH 使用 `session-UUID`。请确认会话空闲且目录一致。仅支持 clean、只读、可续聊，首次消息使用纯文本，最多 600 个 UTF-16 码元，不附加 `context`、会话名或原生旁看。在[审批卡片](#调整权限与实时审批)里核对后确认。DSH 会应用所选模型和权限。

确认框列出目标会话、工作目录、额外工具权限、调用方填写的发起模型和首次消息。首次接入时，CLI 返回匹配的会话 ID 后才显示回复和工具记录。若直到任务结束都未确认 ID，先检查原生会话中是否已收到消息，再按需用 `start_task` 重新确认接入，避免重复发送。使用了 `request_id` 时请为新请求换一个 ID。

接入成功后使用最新任务的 `task_id` 调用 `continue_task`。已有历史可能影响回答，协作记录从接入时开始。CLI 续聊不保证桌面窗口同步，也无法阻止其他客户端同时写入。

#### 模型参数

按接收平台核对参数。模型许可和本机可用档位分别查询。

| 参数 | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `model` | 原生模型 ID | 优先给完整 ID。简称按本机显式映射或唯一匹配解析 | 原生模型 ID，保留已有的档位后缀 | [`deepseek-official/deepseek-flash`](#deepseek-harness) |
| `effort` | 从本机模型目录按 ID 查档位 | 从 `claude --help` 读 CLI 选项 | 从 `agy --help` 读 CLI 选项，按需结合 `agy models` 查看变体 | 不支持 |
| `verbosity` | `low / medium / high` | 不支持。`--verbose` 控制日志 | 不支持 | 不支持 |
| `reasoning_summary` | `auto / concise / detailed / none` | 不支持 | 不支持 | 不支持 |
| `auto_compact_tokens` | 原生历史压缩阈值 | 原生 `--autocompact` 阈值，100,000–1,000,000 | 不支持 | 不支持 |
| `inherit_model_config` | 默认读取允许继承的设置 | 默认读取按模型保存的设置和相关模型环境变量 | 默认读取本地模型设置 | 固定配置，无本机模型参数继承 |

**按需查询思考强度**

知道档位时直接发起任务。需要核实时，用 `get_collaboration_guidance` 查询一个模型。

```json
{"topic":"efforts","recipient":"codex","model":"gpt-6.3-astra"}
```

返回的 `effort_levels` 是来源 `source` 列出的选项。`scope` 标明适用范围。

- `model` 表示 Codex 本机目录对该 ID 的声明。目录可能包含长任务模式，无法据此确认 CLI 实际启动了相应模式。
- `model_id` 表示 agy 列出带有固定档位的完整 ID。`listed_variants` 汇总同一基础型号下列出的变体。MCP 不拼接后缀或替换模型。
- `cli` 表示本机 CLI 帮助中的通用选项，具体型号可能只支持其中部分，或不接受该参数。
- `unknown` 表示缺少可识别的档位信息，`effort_levels` 为 `null`。显式给出的合法标识原样由 CLI 处理。省略参数时沿用已有继承规则。

新任务会校验已知的 Codex 模型档位、CLI 选项以及 agy 固定后缀。冲突时直接报错，不自动降档。查询和启动都不会改动模型许可。

Codex 按文件变化刷新 `models_cache.json`。CLI 帮助按进程缓存 5 分钟，使用绝对路径时也检查可执行文件变化，查询失败后 5 秒内不重试。`agy models` 的缓存为 60 秒，只在主动查询档位或发现型号时使用，可能需要联网。启动和续聊均不拉取远端型号列表。续聊省略 `effort` 时不查档位，显式调档时复用上述本地缓存。

显式指定 Opus 5.5 中等思考强度：

```json
{
  "provider":"claude",
  "cwd":"/absolute/path/to/materials",
  "model":"claude-opus-5-5",
  "effort":"medium",
  "prompt":"本次自洽的任务与输出要求"
}
```

Sonnet 5.5 使用 `claude-sonnet-5-5`。等级含义和支持情况依模型而异；`medium` 是实际参数，不是加入任务文字中的口头要求。

本次显式值优先于匹配的已保存模型设置和默认值。Claude 的环境 effort 可能高于启动旗标，因此适配器会同时固定旗标和该变量。旧版／默认 effort 的解释交给原生 CLI，通过仅含白名单字段的设置快照保留，不自行把旧默认强套到新模型。

首轮解析后将参数、来源和模型设置快照保存在任务中；追问复用快照，不重新读取已变化的本机默认值。设置 `inherit_model_config:false` 可跳过个人偏好设置。显式参数仍按本地能力元数据校验。`clean` 模式仍可继承这些模型字段，权限、hooks、接口地址、密钥和记忆不随之继承。

`get_task` 设置 `details:true` 时，`model_parameters` 返回传给 CLI 的模型参数、来源和是否捕获快照；`reported_model` 仅在 CLI 实际报告时填写。已保存的参数仍受账号权限和平台限制。

`model_report` 比较 CLI 回报与解析后的调用型号。两者字符串一致为 `matched`，不同为 `different`，缺少调用型号时仅标记 `reported`，CLI 没有回报则为 `unreported`。别名或版本后缀也可能导致字符串不同。回报只能说明 CLI 提供了什么，无法独立验证服务端实际运行的模型。精确比较应显式指定完整模型 ID 和 effort。

当前范围是上述模型控制项。`temperature / top_p / max_tokens` 等原生 CLI 未暴露的 API 参数，以及尚未接入的 fallback、结构化输出等独立功能，都会被严格参数校验拒绝，不做任意配置透传。

### get_task

查状态或定位会话时，可以只取元数据。查询立即返回，不附带提问、回答或诊断详情。

| 目的 | 参数 |
| --- | --- |
| 统计共享同一状态目录的客户端已启动且仍在运行的任务 | `{"status":"active","count_only":true}` |
| 按标题、模型和状态查找，最多返回三个任务 ID | `{"title":"优惠券","model":"gemini","status":"completed","limit":3,"fields":["task_id"]}` |
| 只取指定任务的状态 | `{"task_id":"任务 ID","fields":["status"]}` |

- `active` 包含 `starting` 和 `running`。这三种筛选直接核对启动时记录的候选任务，早期会话也能查到。等待启动审批的申请还没启动工作进程，可按 ID 配合 `include_result:false` 查询。
- 其他筛选按「最近」索引倒序查询，每个会话取最新一轮。每页最多检查 32 KiB 内的 20 个候选。标题 `title` 和模型 `model` 按子串匹配，忽略大小写。平台 `provider` 和结束状态 `status` 精确匹配。所有条件同时生效。`limit` 限制返回条数，范围 1–20。即使本页匹配数为零，如有 `next_cursor`，仍可按需把它作为 `cursor` 搭配原筛选条件查下一页。历史计数只统计当前页。
- `fields` 可选 `task_id`、`conversation_id`、`status`、`round`、`provider`、`model`、`title`、`created_at`。指定任务 ID 时只能搭配 `fields` 和可选的 `conversation_id` 校验。精简查询不能同时要求等待、打开视图、选取正文或返回详情。
- 元数据不足时返回 `incomplete:true`，无法确认的数量为 `null`。大历史库升级后尚未启动过新任务、长会话缺失定位记录等情况都可能触发。共享目录的客户端应使用同版服务。更换运行包前还需核对运行状态，不能单凭计数判断。

`start_task`、`continue_task`、`control_session` 默认立即返回任务 ID，便于并行处理其他工作。要在同一次调用中等到答案，加 `wait_until_done:true`；也可用 `wait_seconds` 设置 0–45 秒的短等待。两者互斥。等待在启动锁释放后进行，其他客户端仍可查询或取消。

已经拿到任务 ID、现在需要答案时，只需一次查询：

```json
{"task_id":"返回的任务 ID"}
```

这种不带正文选择项的任务 ID 查询默认保持挂起，直到任务停止，再按原有全文／索引规则交回结果。等待由本地程序监听任务目录实施：检查原子替换后的状态文件，使用一秒一次的轻量健康检查兜底；未变化的 JSON 不重复读取。不调用发起模型判断“完成了没有”。

仅需状态时用 `include_result:false`。`wait_seconds:0` 或 `wait_until_done:false` 表示立即返回，已经结束的任务仍可返回答案。显式正文、范围、索引和详细信息查询也保持立即返回，除非另行请求等待。省略 `task_id` 仅列出最近 20 项任务。

完成等待不增加任务时限：完成、失败、取消或超时都会交回结果。中断工具请求只停止等待，后台任务继续；停止任务使用 `cancel_task`，重连后可用原 ID 恢复等待。答案正文只在工具结果中交回一次，不用进度通知重复发送。

本地 stdio 接入采用“挂起调用完成后返回”，没有实现已结束对话的主动唤醒。客户端单次工具超时需覆盖任务运行时间。当前任务最长运行 3600 秒，例如可在 Codex 的 `[mcp_servers.ai-collab]` 中设置 `tool_timeout_sec = 3660`，覆盖启动和退出收尾；其他客户端接入时设置对应超时。`get_collaboration_guidance({"topic":"delivery"})` 可按需查询这些条件。

已经读过答案、之后只需检查状态时，设置 `include_result:false`，避免再次返回同一正文。该选项不能与章节、索引或范围选择混用；无效组合会明确报错。

运行中默认只返回状态。停止后的回答不超过 8,000 个 UTF-16 码元时直接返回全文；超过阈值时先返回 `output_total_chars`、`result_index` 和读取提示，不先截取正文开头。阈值可通过宿主环境变量 `AI_COLLAB_INLINE_RESULT_CHARS` 配置，只影响首次回传方式，不限制生成长度。正文始终完整保存在本地。

索引在本地按需提取原有 Markdown 标题；代码块中的伪标题不会当成章节。单一标题下有大段正文时，同时提供整个章节和可单独读取的小段。无标题时按段落、列表、代码块和长文本范围建立条目。条目包含 ID、标题或类型、原文短摘录及起止位置，不调用模型生成摘要，不要求接收方按固定格式写回答。索引本身较大时分批提供，将 `result_index.next_offset` 作为 `index_offset` 继续读取；极端碎片化内容会明确标记索引合并，并保留剩余原文范围。

需要模型参数、会话和权限信息、续接条件、用量或耗时时，设置 `details:true`。可同时设 `include_result:false`，避免重复带入正文。

普通失败回报最多给出 384 个 UTF-16 单元的诊断，列表每项最多 128 个。过长时标出 `error_truncated`，同一错误不再同时充当默认答案。需要完整已保存诊断时用 `details:true, include_result:false`。原生错误中有可取回的正文时也可显式取全文。

```json
{"task_id":"任务 ID","details":true,"include_result":false}
```

按需要选取下列一行作为一次读取请求。

```jsonl
{"task_id":"任务 ID","include_result":true}
{"task_id":"任务 ID","sections":["s2","s5"]}
{"task_id":"任务 ID","output_offset":12000,"output_limit":90000}
{"task_id":"任务 ID","index_offset":24}
```

显式 `include_result:true` 可一次取得全文；指定章节可一次读取多段，并按原文顺序合并重叠范围。显式范围仍带必要的截断和后续位置标记，但不再设 60,000 字符单次上限；省略 `output_limit` 表示读取剩余部分。章节选择、范围读取和索引翻页需分别请求。索引翻页也不能与 `include_result:true` 混用。`include_result:false` 只查状态和已有输出长度，不返回正文或索引。

范围位置按 UTF-16 单元计算；请求边界落在 emoji、部分数学字符等代理对内部时，会扩展到完整字符，并返回实际 `output_offset` 和 `next_offset`。连续读取使用返回的后续位置，避免漏字或重复。

普通任务标记完成需同时满足 CLI 正常退出、收到原生轮次完成确认并取得非空回答。缺少确认时按失败保留已有文字和可恢复会话，不能把中间输出当作完整答案。

索引是导航，不是回答摘要；完整审查需要接收方主动取得完整相关内容。原文位置沿用 JavaScript 字符串索引，不是 token 计量。终态索引最多缓存 4 份，普通短回答、显式全文和状态查询不生成索引；运行中变化的内容不提供稳定章节选择。

状态为 `starting`、`running`、`completed`、`failed`、`cancelled`、`timed_out`。`completed` 表示 CLI 成功退出并返回了最终回答；回答中的事实、改动和验证声明仍需按任务核验。

### continue_task

`prompt` 提供新指令。可选的 `context` 单独传递新增证据，原生会话负责保留已有历史。双方可按需互告查阅范围，仍可复核同一材料。

```json
{"task_id":"已完成的一轮任务 ID","prompt":"核对原文第 3 段，再重新判断你的第二条意见。"}
```

继续指定会话，返回新的任务 ID；保留平台、目录和模型，累计轮数。默认沿用[会话权限](#调整权限与实时审批)，可按需调整。只允许从最新且已停止的可恢复轮次继续，一个轮次只允许接出一个后续任务。取消、超时或失败后，只要保留了原生 session ID，仍可显式续接；单次会话或尚未获得 session ID 的任务不能续接。

需要调档时，在 `continue_task` 中传 `effort`，例如 `{"task_id":"上一轮任务 ID","prompt":"复核边界条件。","effort":"high"}`。新档位从本轮起沿用，省略时继承上一轮，不重读本机默认设置。模型 ID 和原生会话不变。可选值与首轮使用同一套[档位查询](#模型参数)和校验规则。Antigravity 的固定档位型号与所选档位冲突时拒绝续接，不自动换型号。可从 `get_task` 的 `details:true` 核对传给 CLI 的值。

续接只提供新的指令、证据或需讨论的意见编号。原会话已有的材料不必再次整份粘贴。

### cancel_task

```json
{"task_id":"正在运行的任务 ID"}
```

提出取消请求，再用 `get_task` 确认最终状态。后台 worker 终止 CLI 进程组，对忽略正常终止信号的进程继续强制结束。取消不会撤销此前已经写入的文件。

<a id="control_session按需原生操作"></a>

### control_session

先查询特定平台和操作，只返回该操作的能力、原生选项与限制，不读取观察或本地模型配置，不启动 CLI 或模型：

```json
{"recipient":"claude","operation":"compact"}
```

该参数属于 `get_collaboration_guidance`。已知能力时可跳过查询，直接调用 `control_session`：

```json
{"task_id":"最新轮次的任务 ID","operation":"compact","options":{"focus":"保留目标、已定决定与未完成项"}}
```

操作创建新的任务 ID，使用原有 `get_task` 查询、`cancel_task` 取消，之后可从新任务继续普通对话。模型和原生 session、权限来源与任务链保持一致；每次操作仍需明确请求，可能消耗模型额度。模型禁用、启动前与运行中检查、并发、超时和本地记录均沿用现有实现。

| 平台 | 原生手动压缩路径 | 此适配器选项与边界 |
| --- | --- | --- |
| Codex | 短生命周期 app-server：`thread/resume` → `thread/compact/start` | `options` 只接受空对象；只开放原任务的 `native` 模式。app-server 没有 exec 路径的忽略配置／规则旗标，`clean` 会话明确拒绝，不自动降级。须收到当前 thread 的压缩项完成与成功轮次事件 |
| Claude Code | 恢复旧 session，直接发送原生 `/compact` | `options.focus` 可选，单行、最多 4000 字符；安全模式、禁用模型工具；须收到 manual `compact_boundary` 才确认完成 |
| Antigravity | 未接入 | 不支持手动压缩 |
| DeepSeek Harness | 未接入 | 不支持手动压缩 |

Codex 和 Claude Code 的压缩路径已核对官方协议与本机 CLI 格式，模拟 CLI 测试通过；Codex 的真实初始化及 stdin 关闭退出已验证。尚未运行会消耗额度的真实压缩，能力查询如实标明该验证范围。CLI 返回 success 或普通摘要而没有原生压缩完成证据时，任务不能报告压缩成功。

平台专有选项按适配器校验，不提供原始命令透传。新平台或新操作在适配器内扩展，普通协作不会启动这些控制路径，也不会常驻原生进程。

### show_collaboration

在支持 MCP Apps 的发起客户端中，为已有任务挂载实时卡片。必填 `task_id`。已知发起模型时可以传 `initiator_model`。挂载本身不启动模型。

`allow_input` 默认为 `true`。可续聊会话的最新公开轮次在启动中、运行中，或成功、失败结束且有可续接的原生会话 ID 时，会显示输入框。单次会话不显示输入框。传 `allow_input: false` 可将这张卡片设为只读。要切换模式，用同一任务 ID 重新挂载即可，原卡片的设置保持不变。侧栏「协作回看」不提供输入框或审批控件。

可输入卡片在首次加载、切换轮次、完整刷新或同一服务进程内另一张卡片保存设置时预览下轮权限。普通流式更新、历史翻页和只读卡片跳过这项检查。启动前仍会复核权限。同轮插话和排队的区别见[卡片插话与撤销](#卡片插话与撤销)。

```json
{"task_id":"任务 ID"}
```

启动或续聊返回 `"view":"inline"` 时，优先复用仍在同步的可见卡片。需要新卡片时调用一次此工具。用 `get_task` 取回模型回答。显示、翻页与恢复见[内嵌协作卡片](#内嵌协作卡片)。

## 上下文和权限

父聊天记录不会自动传入。发起方决定 `prompt`、`context` 和工作目录；服务不替模型编写任务，也不固定“谁负责规划、谁负责实现”。

平台能力集中在 [src/platforms.ts](../../src/platforms.ts)，与 `guidance/<平台>.md` 的使用观察分开。能力查询不读取观察文件；准备协作时再按所选双方读取。仓库默认不提供个人观察。需要时可在本地创建对应文件，记录具体任务和适用条件。同一平台兼任双方角色时只返回一份观察，并标明两个角色。

接收方每轮只自动获得共用短执行规则、权限摘要和显式提供的 `prompt`／`context`，不再附带平台观察、发起方准备结果或父聊天。由本服务启动的 worker 也不能调用发起方参考入口。角色变化可以发生在其他发起会话，已见内容不会因此被遗忘。

观察在 MCP 进程内按需缓存，每个平台首次请求读取一次，后续请求复用；修改观察文件后重启该 MCP 服务生效。执行任务、查询状态和追问不读取观察文件，也不扫描全部文档。

新任务继承参数或显式查询本机模型时，服务按文件标识、大小和修改时间检查缓存。文件变化后按需重新读取，无需重启。进程环境变量变化仍需重启。追问和 worker 复用首轮快照。

必须有已验证的底层读取边界时，可显式设置 `require_verified_read_boundary: true`。服务在工作目录检查、任务落盘及 CLI 启动前核对能力；不满足就报错，不改用提示词代替。当前 Codex、Antigravity 和 DSH 未接入文件读取边界，Claude Code 的原生文件工具是否拒绝越界读取尚未专项实测。四个平台均无法满足该条件。

该字段不等于文件白名单：当前仍不接受 `allowed_read_paths` 等未实现参数。启动与追问采用严格参数校验，不会静默丢弃这些字段。追问保持原任务条件；已经看过的材料不能靠新提示撤回。

`clean` 是默认值：

- Codex 跳过用户配置和 execpolicy 规则，按次关闭记忆读取、记忆生成和项目 AGENTS 注入；按次将工作目录标记为不受信任，防止加载项目配置。此标记不保存到用户配置。仍保留 CLI 登录，管理策略由平台决定。
- Claude 使用 `--safe-mode` 跳过记忆、CLAUDE.md、插件等定制，保留订阅认证，同时关闭外部 MCP 和斜杠技能。
- Antigravity 拒绝 MCP 工具调用。即使使用 `clean`，原生 CLI 仍可能加载全局或工作区规则和 hooks。
- DeepSeek Harness 使用临时只读配置，保留原生凭据和文件读取能力，仅支持 `clean`。

发起方参考资料不会因 `clean` 或 `native` 模式自动注入接收方。`native` 下仍须考虑平台自身会加载哪些上下文。

`native` 保留更多平台原生上下文。Codex 此时会按自身规则加载配置、MCP 和 hooks，它们可能在内置 sandbox 外执行；如需可靠限制文件改动，应保持 `clean`。Claude 两个模式都关闭外部 MCP 和斜杠技能，命令执行按任务单独开放。

`clean` 只减少部分上下文来源，不能保证只读取工作目录内的文件。需要独立第二意见时，应将选定原材料放入单独目录，避免把第一方结论或用户倾向也放在里面。这里没有实现自动文件快照或按文件精细授权。

下表列出 `approval_mode: "deny"` 时的工作区权限。支持实时审批的新会话默认启用[手动审查](#原生审批方式)。

| `access` | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `read-only`（默认） | 官方 read-only sandbox，自动审批关闭 | 基础文件工具 Read、Glob、Grep，使用 restricted / dontAsk | 拒绝 `write_file(*)`，不提供文件读取白名单 | 原生只读配置，禁用审批 |
| `workspace-write` | 官方 workspace-write sandbox，默认关闭自动审批 | 基础文件工具增加 Edit、Write，使用 restricted / acceptEdits | 使用 `accept-edits`，保留任务的工具限制 | 不支持 |

在 Codex 或 Antigravity 打开 **协作回看 → ⚙ 设置 → 模型权限**。Antigravity 右侧「协作面板」的目录也有同一入口。没有历史记录也能设置。

1. 选择「平台」和「模型」。列表来自本地模型策略中已放行的 ID。打开列表不会探测 CLI、检查登录或检索历史会话。列出模型仅表示策略已放行。
2. 选择新协作使用的网页工具和可选 Shell，在「卡片改动的预选范围」中设置以后在实时卡片修改权限时的默认时长。
3. 点「保存」或「撤销」后可切换模型。若另一页面先保存了更改，重新打开设置以读取最新值。

可交互实时卡片的「模型权限」直接对应当前模型。其他已打开的卡片可刷新获取新的预选范围。现有会话和已保存的下轮申请保留各自的权限和范围。只读内嵌卡片仅提供显示设置。回看页不能发送消息或批准申请。

同一 MCP 状态目录下的新协作会读取该偏好。接入原生旧会话和续聊不套用新默认值。保存偏好不会修改模型策略或批准操作。申请 Shell 或显式启用偏好中关闭的网页工具仍需确认。平台和模型的权限上限始终有效。自带 Shell 的平台会显示「原生自带」。网页开关控制下表中的工具，无法保证全面断网。

- `start_task` 省略 `web` 和 `capabilities` 时使用模型偏好。未保存时默认开放已接入的网页工具，关闭可选 Shell。`web` 只覆盖一轮，`capabilities` 显式指定完整工具列表。
- `continue_task` 两项都省略时按会话设置执行。比如默认开启时，第二轮传 `web:false`，第三轮省略即可恢复开启。连续临时覆盖也不会改变会话设置。Claude 继承的命令联网域名在临时关闭时暂停，下一轮恢复。`web:false` 不能与非空的 `shell_network_domains` 同时传入。
- 要持续设置会话工具，单独给出 `capabilities` 列表（包括空列表）。例如 `capabilities: []` 持续清空附加能力，某一轮临时传 `web:true` 后，下一轮仍为空。显式网页能力与 `web` 开关不要同时传。仅指定 `["shell"]` 不会额外打开网页工具。
- agy 的 `read_url` 同时控制网页读取和沙箱命令联网。关闭后仍不能保证拦截独立的 `search_web` 或已获准在沙箱外执行的命令联网。

工具与文件写权限分别设置：

| 能力 | Codex | Claude Code | Antigravity | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| `web_search` | 启用原生 `--search`，关闭时用 `web_search="disabled"` 禁用搜索 | 开放并预授权原生 WebSearch | 独立搜索开关未接入 | 不支持 |
| `web_fetch` | 当前未接入，显式请求会报错 | 开放并预授权原生 WebFetch | 放行 `read_url(*)`，同时开启 Shell 时沙箱命令也能联网 | 不支持 |
| `shell` | 原生 exec 已有命令工具，保留原 sandbox | 开放 Bash，强制原生 sandbox | 从终端沙箱启动，未启用 `web_fetch` 时沙箱命令不联网，不支持 `shell_network_domains` | 不支持 |

例如只允许 Claude 搜索，关闭网页直接读取：

```json
{ "provider": "claude", "model": "claude-sonnet-5-5", "cwd": "/path/to/project", "prompt": "核实相关官方文档并给出来源", "capabilities": ["web_search"] }
```

需要编译或测试时，按任务开放 `shell`；会写构建产物的任务使用 `access: "workspace-write"`。Claude 的 Bash 禁止脱离 sandbox 重试，sandbox 不可用时拒绝运行。只读 Bash 禁止写入项目目录，保留原生临时／运行状态写入；允许编辑时沿用原生工作目录和临时目录写入规则。**shell 的原生读取范围比 restricted 文件工具更广**，不能把它当作目录读取白名单。

Claude 命令联网默认关闭；需要时通过 `shell_network_domains` 指定域名，拒绝裸通配符 `*`，可含子域通配符和端口，例如 `["registry.npmjs.org", "*.example.com:443"]`。域名限制由原生 sandbox 的严格白名单实施，不能在命令中临时扩大。WebSearch／WebFetch 单独开放，开启它们不会同时开放命令联网。非空域名列表当前只接入 Claude shell，其他组合会报错。原生管理策略仍可能施加额外限制。

`capabilities: []` 清除额外能力。去掉 Claude shell 时，同时清除继承的命令网络域名。Codex 的原生 shell 属于基础能力，不受这个额外能力列表关闭。

发起方可按需查询 `get_collaboration_guidance({"recipient":"claude","capability":"shell"})`，只返回该能力的接入状态和限制，不启动 CLI 或读取行为观察。普通任务不增加探测进程；只有启用 Claude shell 时才配置命令 sandbox。

本机 Claude CLI 2.1.332 的工具开放、sandbox 写入限制和命令网络白名单已用本地模拟 API 驱动验证；网络测试访问公开示例站点，未调用真实模型。WebSearch／WebFetch 的真实服务调用尚未实测。显式编辑授权由发起客户端根据用户请求判断，MCP 服务不充当用户授权系统。

同一历史空间内，本服务拒绝两个写任务同时操作相同或上下级目录。Codex App Server 的 Auto 和启用 Shell 的 Antigravity Auto 即使初始只读也按写任务调度。不同 Git worktree 可以并行。目录规则无法发现两个不相邻目录通过硬链接等方式共享同一文件，外部编辑也不受本服务调度。只读任务可以与写任务并行，但读取过程中内容可能变化；需要稳定审查材料时使用独立副本。

子会话继承 `AI_COLLAB_CHILD` 标记。该标记存在时，MCP 拒绝所有工具调用，包括查询历史、准备信息和取消。这层检查只覆盖本 MCP 接口。同一系统账号下的文件访问仍取决于原生工具和系统权限。

### 调整权限与实时审批

在可输入的实时卡片里展开「下轮权限」，可分别调整工作区、实时审批和工具。显示「不支持」时可点开查看原因。改动自动保存到本机，输入框留空即可。正在执行的这一轮沿用原权限。

- 未改动时，面板显示下轮沿用或恢复的会话权限。改动工作区、审批、工具或命令联网域名后，才会显示「这次改动」的范围。「仅下一轮」会在该轮结束后恢复会话原有权限。「后续沿用」会保留这次改动，直到再次调整。额外读取路径始终只限一轮。
- 例如，会话原先开着网页读取、关着 Shell，临时开启 Shell 后，再下一轮仍能读取网页，Shell 恢复关闭。选「后续沿用」则会继续开启 Shell。要让以后每次修改都预选这个范围，请在「模型权限」中保存。初始预选为「仅下一轮」。下一轮启动前点「撤销」可清除已保存的申请。
- 无论你在卡片里发送，还是发起方 AI 调用 `continue_task`，同一会话的下一次公开续聊都会优先采用你调过的设置。更改工具开关会替换整组工具，包括网页工具。
- 保存不会授予权限。扩大权限仍需在启动前确认。等待审批时若修改或撤销，旧确认不能启动任务。另一张卡片提示设置已变化时，刷新后再编辑。重启或拒绝启动后，未使用的申请仍会保留。要先私聊或压缩会话，请先撤销申请。查看历史、仅同步和同轮插话都不会用掉这份设置。

- `access`、`capabilities`、`shell_network_domains` 和 `approval_mode` 受 `permission_scope` 控制。工具调用默认沿用到后续轮次（`session`），传 `"turn"` 后下一轮恢复原设置。`web` 和 `read_paths` 始终只管本轮。会话的上下文模式保持不变。
- 新任务以精简上下文、工作区只读和平台默认工具为基础，再应用用户权限上限。使用原生上下文、允许写入、增加工具或命令联网域名、申请额外读取时，核对接收方、目录和授权范围，点「允许」或「拒绝」。普通读取、缩小权限不增加确认。用户策略和原生沙箱仍然生效，失败后不会自动重试。
- `start_task` 或 `continue_task` 返回 `awaiting_approval` 时，复用正在同步的交互卡片。卡片没打开或已暂停时，用返回的 `task_id` 调用一次 `show_collaboration`。用 `get_task` 等待或用 `cancel_task` 撤回。批准后才启动，拒绝不新增轮次。在支持卡片审批的客户端里启用 `review`，或对 Claude Code、Antigravity ACP 启用 `auto` 后，即使指定等待，发起或续聊也会先返回任务 ID。请保持交互卡片可见，用 `get_task` 等待结果。待确认申请仅在发起它的 MCP 连接中有效。申请从发起时计时，晚打开卡片不会延长 90 秒期限。服务连接断开或超时后，未处理的申请失效。
- 卡片确认依赖可信的 Codex 或 Antigravity 桌面客户端将应用专用调用和 `_meta` 与模型隔离。每张交互卡片获得只对当前申请有效的一次性凭证，任意一张处理后其余凭证同时失效。它无法防范恶意客户端冒充本人。只读卡片和侧栏回看没有确认入口。其他客户端默认拒绝需要确认的操作。macOS 用户可在 MCP 服务环境中显式设置 `AI_COLLAB_APPROVAL=system` 后重新加载，改用系统确认框。插件不会自动切换到系统弹窗。
#### 原生审批方式

**新会话默认使用 `review`**，前提是接收方支持实时审批且有可用的审批入口。卡片只列出当前通道支持的选项。已获准的操作可直接执行，只有 CLI 上交且插件支持的申请才会交给你。平台直接拒绝的操作仍被拒绝。

- `review` 将可审批的申请交给你。在可信客户端用 `view: "inline"` 打开实时卡片并保持可见。只读页面不能审批。
- `deny` 拒绝仍需审批的请求。通道不支持实时审批或宿主没有可用的审批入口时，项目默认采用这种方式。
- `auto` 需要明确申请并确认。原生审查器可能批准额外读取、执行已启用的工具并消耗额外额度。卡片只会显示它继续上交且插件支持的申请。

同一份申请只需确认一次。申请写入工作区、启用自动审查或扩大命令权限时，弹窗会列出接收方、工作目录、授权时长和相关风险。后续若有具体工具另行请求审批，再单独处理。普通路径申请仍用简短提示。

| 接收方与通道 | 可选方式 | 运行中可处理的请求 |
| --- | --- | --- |
| Antigravity [ACP](https://antigravity.google/docs/ide/extensions/acp/) | `deny`、`review`、`auto` | 可确认单次文件读取、已允许写入时的工作区编辑，以及开启 Shell 后 Auto 上交的单次命令。不授予持久权限。 |
| Antigravity [后台模式](https://antigravity.google/docs/cli/headless/)或终端 | `deny` | 启动前申请额外路径。运行中无法等待审批，拒绝后不自动重试。 |
| Claude Code [标准输入输出](https://code.claude.com/docs/en/permission-modes) | `deny`、`review`、`auto` | 一次确认一个已启用的工具调用，保留 `--restricted`、沙箱与 MCP 限制。原生分类器是否可用取决于账号与模型。 |
| Codex [App Server](https://learn.chatgpt.com/docs/app-server#approvals) | `deny`、`review`、`auto` | 手动审查只接受本轮明确列出的本地读取路径。自动审查由 Codex 原生审查器决策。 |
| Codex exec 与 DeepSeek Harness | `deny` | 不支持运行中审批。DSH 保留只读配置。 |

**选择顺序**　新会话优先采用调用时明确指定的 `approval_mode`，其次是用户在 `approval_defaults` 中为该平台指定的值，最后采用项目默认值。若要让 Antigravity 默认走后台通道，可由本人在 `model-policy.json` 顶层加入 `"approval_defaults": {"antigravity":"deny"}`。`antigravity`、`claude`、`codex` 三项均可省略，只接受 `review` 或 `deny`。添加该字段前请先更新共用配置的所有客户端。明确指定不支持的模式会在启动前报错。用户设定的权限上限始终生效。

**已有会话**　续聊沿用会话的审批模式，旧记录未保存模式时沿用 `deny`。修改默认值不会改变已有会话的模式或通道。传 `permission_scope: "turn"` 后，下一轮恢复会话原有模式。若首轮临时指定，下一轮恢复新建时选定的默认值。

#### Codex 自动审查

在 Codex 原生可续聊会话（`context_mode:"native"`、`session_policy:"resumable"`）中，选择「下轮权限 → 实时审批 → 原生自动审查」，或传 `approval_mode:"auto"`。可将「工作区」保留为「只读」，从只读沙箱启动。只想调整下一轮时，选择「仅下一轮」，或传 `permission_scope:"turn"`。

原生审查器可能批准额外写入、在沙箱外执行命令或通过网络发送数据，无需你逐项确认。关闭网页搜索仍可能允许命令联网。本人配置的 `workspace_write:false` 或 `web_tools:false` 会阻止启用此模式。插件发送提问前会核对实际沙箱、审批策略与 `auto_review` 审查器。若服务返回审查事件，卡片会在工具详情中显示。要恢复只读，先选择「手动审查」或「拒绝待审批操作」，再把「工作区」设为「只读」。

#### Antigravity 会话

- 在支持实时审批的客户端里，Antigravity 新会话默认走 ACP。首轮为整个会话指定 `deny` 会选择后台通道。若只在首轮使用 `deny`，且下轮要恢复 `review`，首轮就会使用 ACP。ACP 会话切回 `deny` 时仍沿用原通道。已有后台会话、接入的外部会话和 `view: "native"` 保持原通道。要使用 ACP 需新建会话，历史不会自动导入。
- 使用 `approval_mode:"review"` 和 `capabilities:["shell"]` 时，命令在沙箱内运行，默认不联网，插件拒绝脱离沙箱的申请。再开启 `web_fetch` 会同时允许沙箱命令联网。单独开启网页读取不会启用 Shell。
- 要在本轮同时使用[原生 Auto](https://antigravity.google/docs/sandbox/)、Shell 和联网，传 `approval_mode:"auto"`、`capabilities:["shell","web_fetch"]` 和 `permission_scope:"turn"`。即使工作区初始只读或关闭了网页工具，Auto 仍可能批准在沙箱外执行命令、写入和联网。本人设置的 `workspace_write:false`、`shell:false` 或 `web_tools:false` 均会阻止 Auto 与 Shell 组合。
- 当 ACP 上交支持的 `run_command` 申请时，实时卡片显示实际命令，供你本次允许或拒绝。原生审查器已决定的操作不会再弹窗。缺少明确的一次性授权选项时，插件拒绝申请。在 macOS 的 agy 1.6.3 上，之前已验证后台沙箱读取成功、工作区写入被拒绝，以及经批准的 ACP 外部读取成功。Auto 下已实测沙箱命令访问公开网页及强制询问规则触发 ACP 申请。卡片的确认和拒绝通过回放该申请验证。
- 两种通道都可通过 `read_paths` 申请本轮额外读取，最多 8 个已存在的绝对路径。卡片里每行填一个，确认前核对真实路径。目录授权包含所有子目录，接收模型会收到路径，授权本身不会列出文件。关闭 Shell 时尽量给出准确文件名。这些[规则](https://antigravity.google/docs/permissions/)增加可读范围，不限制平台原本就能读到的文件。外部会话需先完成接入再申请额外路径。
- 仅 ACP 在 `<状态目录>/.agy-acp/<会话 ID>/` 保存原生数据。ACP 使用独立配置目录，忽略 `AGY_CONFIG_DIR`。每轮启动前重写权限配置，续接时核对原会话，发送前核实模型、档位和审批模式。插件不复制登录凭据。原生历史与日志独立保留，MCP 的归档和删除命令不处理这些文件。续聊需要保留此目录。客户端不支持或续聊目录缺失时直接失败，不另开会话。

等待审批时不占任务锁。运行中审批计入该轮超时。无需新增轮询、模型调用或常驻服务，只校验明确申请的额外路径，卡片流式更新不重复读取策略。授权到期会限制后续操作，已经读到的内容仍可能留在原生历史中。

## 会话、历史与用量

CLI 进程每轮启动，回答完成后退出；逻辑会话历史另行处理。当前不会自动打开独立聊天窗口，也不保持模型进程在线或发送保温消息。

| `session_policy` | 原生历史 | 后续使用 |
| --- | --- | --- |
| `resumable`（默认） | 由 CLI 持久化 | 同一工作且旧历史仍适合带入时，用 `continue_task` |
| `single-use` | Codex 使用 `--ephemeral`，Claude 使用 `--no-session-persistence` 关闭原生会话持久化 | 不能续接。结果仍可按任务 ID 查询 |

Antigravity 和 DeepSeek Harness 只支持 `resumable`。

单次模式关闭的是原生会话历史持久化，本服务的任务输入、结果和必要元数据仍保留；平台服务端日志和提示缓存由平台管理。CLI 不支持指定旗标时任务明确失败，不自动退回可恢复模式。

独立第二意见、无关任务或需要排除已见信息时，使用 `start_task` 创建新会话。角色、权限、材料版本变化时先判断旧历史是否适合继续。需要精选摘要时由发起方放入新任务，不自动增加模型摘要调用。

详细查询的 `history_mode` 区分新会话 `new`、原生 ID 已确认的 `resumed`、未确认的 `resume_unconfirmed` 和 ID 冲突的 `session_mismatch`。ID 冲突会停止执行并阻止沿错误分支续接。`can_continue` 和 `cannot_continue_reason` 同时反映生命周期、权限和后续轮次。单轮超时与缓存失效都不代表会话过期。原生客户端仍可能清理历史，可读记录无法自动恢复原生会话。

### 消息归属

各平台启动任务时均可传 `initiator_model`。只填已知的发起模型名，不填客户端名。该字段用于来源说明、卡片和自动命名，不改变权限。接收方会看到发起 AI、用户本人或卡片输入的来源和回答对象。卡片输入未验证身份，静默补充不要求单独作答。

明确填写的名称优先。省略时，服务可读取本次 `start_task` 请求的 `_meta` 中的 `ai-collab/initiator_model`，也兼容 `openai/model`、`com.google.antigravity/model`、`model`、`modelId` 和 `model_id` 字符串。能否取得取决于客户端。服务不会用客户端名、本机默认模型或其他聊天推断。该标注未经核验，不授予权限。

`get_task` 加 `details:true` 可查看 `route`。只查归属时再加 `include_result:false`。普通回传不携带这组字段。

- `conversation_id` 是首轮任务 ID。`message_id` 是本轮任务 ID，`round` 是本地轮次。已完成的回答通过 `reply.in_reply_to` 对应请求。原生会话 ID、模型和可编辑标题都不用于选择本地会话。
- `sender` 由入口决定。MCP 发起和续聊记为 `initiator`，原生控制操作记为 `system`，缺少来源的旧任务记为 `unknown`。独立交互入口直接发出的消息记为 `user`，来自卡片的新轮次记为 `card`。MCP 返回的网页链接仍只读。正文或工具参数不能指定身份。普通 CLI 输入含简短的来源说明，平台仍可能把整段文本当成同一角色。
- [本轮插话](#卡片插话与撤销)沿用原任务 ID 和轮次，原请求的 `sender` 保持不变。公开轮次有已确认的插话时，`get_task` 的详细结果用 `interjections` 返回条数。可在卡片或本机可读副本中逐条查看来源和正文。
- 当前 `recipient` 为指定会话的接收端 `agent`，可见范围 `visibility` 默认为 `conversation`，私聊为 `direct`。`reply_required` 表示消息是否要求作答。控制操作和回答本身不要求继续回复。查看不触发投递。
- 在 `get_task`、`continue_task`、`control_session`、`cancel_task` 中，可随 `task_id` 传预期的 `conversation_id`。不匹配时拒绝执行。续聊和控制操作仍须指定最新可续接的任务 ID，同一父轮最多成功接出一轮。省略 `conversation_id` 时沿用原有按任务 ID 操作的方式。

这个校验用于防止选错目标。共用同一状态目录的 MCP 客户端仍可查询该目录的任务。需要限制旁观者看到的内容时，只交付[单会话只读链接](#单页查看)。

### 用量口径

原生 CLI 还会带入基础提示和工具上下文，短问题也可能有较高的输入量。分别核对缓存命中、模型报告的 token 与实际额度变化。

详细查询中的 `usage_reports` 只保留 CLI 实际报告的 token 字段及来源、范围和 `interim`／`final` 标记；未报告时为 `null`，未提供的计数字段省略。已报告的零保留为零。失败、取消或超时保留退出前已收到的报告，不能据缺失数据判断零消耗。

| 来源 | `scope` | `input_basis` | 如何理解 |
| --- | --- | --- | --- |
| Codex App Server `thread/tokenUsage/updated` | `session` | `includes_cache` | 取原生会话的 `total`，同轮插话可能产生额外推理请求 |
| Codex `turn.completed.usage` | `session` | `includes_cache` | 本机 CLI 将原生会话总计快照映射至该事件，不按轮次重复相加 |
| Claude `result.usage` | `turn_main_loop` | `excludes_cache` | 当前用户轮次主循环的报告；缓存读写单列 |
| Claude `result.modelUsage` | `session` | `excludes_cache` | 按模型报告的累计快照，涵盖更广的查询流程；不是新增一份可与主循环相加的消耗 |
| Claude `assistant.message.usage` | `last_reported_step` | `excludes_cache` | 最后收到的单步报告；终态报告未到达时保留为 `interim`，不代表整个任务 |
| Antigravity `step_update.usage` | `last_reported_step` | `excludes_cache` | 最近一步的临时报告 |
| Antigravity `result.usage` | `session` | `excludes_cache` | 最终会话报告，不与单步报告相加 |
| DSH `dsh.step_end.usage` | `last_reported_step` | `unknown` | 只记录最近一步的临时用量，缓存统计口径未知 |

不同来源或范围的报告不能直接求和；当前不推算累计值的本轮增量，也不把 CLI 的美元估算当订阅实际扣费。口径依据本机 Codex 0.172.0、Claude Code 2.1.332 的接口与官方资料。

详细查询中的 `timing` 返回 worker 启动等待时间（`worker_start_delay_ms`）、CLI 执行时长（`execution_ms`）和首个可识别事件时间（`first_event_ms`），单位为毫秒。首个事件通常是会话元数据。未知值为 `null`。

模型侧缓存与本地观察文件缓存分别管理。恢复会话不保证缓存命中；保持本地进程存活也不能保证缓存有效。这里通过现有事件观测用量，不另发缓存探测请求、不维护常驻池。

历史保留与清理仍由原生 CLI 和本服务各自管理，本版不自动删除历史或结果。

### 本地 Markdown

本地另有供人回看的入口：

- `conversations/README.md`：会话索引。
- `conversations/<会话ID>/README.md`：该会话的轮次列表。
- 每轮 Markdown：委派任务、显式材料、对方回答和状态。

新轮次在启动及结束时自动更新，只写当前轮，轮询不重写整段历史。记录以 0700 目录、0600 文件保存并排除出 Git。可读副本写入失败会记录到 stderr，不阻止任务执行；原始任务保存在 `.state/<任务ID>/`。备份或迁移时请复制整个目录。`task.json` 保存状态、最终回复和详情索引。较大的提问和参考材料保存在 `material.json`，大段工具输入输出按需追加到 `tools.bin`。查看和导出自动还原对应内容，旧版内联记录仍可读取。

查看、展开或打开这些本地记录不需要模型请求。服务不会把记录自动注入主 AI 或接收方上下文，默认工具返回也不附加一份记录正文。需要文件位置时，可在 `get_task` 的详细查询中取 `record_path`。

回填已有任务，或刷新由旧 MCP 进程生成的记录，可运行：

```bash
npm run records
```

该命令仅本地读取原始状态、导出记录，终端只输出轮次数量和索引路径。精简模式下也可使用。

### 历史空间与单会话清理

默认情况下，指向同一状态目录的客户端共享列表、公开历史与续接能力。按项目或客户端分开时，在宿主的 MCP 服务环境中设置 `AI_COLLAB_HISTORY_SCOPE`，例如 `lab-a`。同名空间、同一基础目录继续共享。重载服务后生效。任务参数无法切换空间。变量未设置时沿用旧路径，不扫描或迁移原有历史。移除变量并重载可回到旧空间。

空间名支持 1–48 位小写字母、数字、下划线和短横线，首位须为字母或数字。状态根目录追加 `.scopes/scope-<名称>`，默认可读副本放在该空间的 `conversations` 内。单独指定了可读目录时，该目录也追加相同后缀。各空间独立计算并发、目录写入冲突和请求 ID 去重。操作同一工作目录时建议共用空间。该分组不隔离操作系统账号、原生 CLI 历史或模型许可。

清理只提供本机命令。先关掉对应查看页，完成或取消任务，处理排队、待同步消息和接管。终端与宿主需使用相同的空间和目录设置。使用首轮任务 ID，即 `route.conversation_id`，不要填原生 session ID。

```sh
npm run history -- <会话ID>
npm run history -- <会话ID> --archive <confirmation>
```

第一条只预览目录、创建时间、轮数、私聊轮数和确认码，不显示问答。核对后第二条将该对话的原始轮次、工具详情和可读副本移入返回的两个隐藏归档目录（副本不存在时只有一个）。归档仍占用磁盘。要回看归档，可直接打开可读副本。已归档的会话不再出现在活动目录，也无法直接续接。

命令行归档用于离线保存。如需随时取消归档或从回收站恢复，请使用[侧栏协作回看](#侧栏协作回看)。

如需永久删除，先自行备份，再用 `--delete` **替代** `--archive`。两者只选一项。执行前会在共享锁内重新核验。预览过期、记录链断裂、目录含未知文件或符号链接时拒绝操作。清理后保留必要的 ID 和时间索引防止重复请求。不会清理其他导出目录、备份、已加载的页面内容、宿主聊天或原生平台上的会话。若删除阶段报错，按输出检查残留的临时目录。

## 查看问答记录

每轮工具调用的参数包含委派任务，完成结果包含对方回答。主 AI 使用这份结果，你在宿主界面查看同一份结果；不要为了展示再调用一次 `get_task` 取相同正文。宿主是否完整显示工具参数与结果取决于它的界面。

### 选择显示方式

新任务优先使用本次指定的 `view`，省略时依次采用接收平台的设置、全局默认值、后台运行。续聊省略 `view` 时沿用上一轮的方式。临时指定只影响这条会话，不改配置或其他会话。

用户级配置保存在 `~/.config/ai-collab-mcp/view-defaults.json`。`providers` 按**接收平台**选择。在 Antigravity 中发给 Codex 的新任务读取 `providers.codex`。下面的设置让这类任务默认使用内嵌卡片，其他接收平台默认后台运行。

```json
{
  "default": false,
  "providers": {
    "codex": "inline"
  }
}
```

`providers` 使用接收平台 ID（`codex`、`claude`、`antigravity`、`dsh`）。两个字段都可省略。布尔值 `true`、`false` 不加引号，内嵌卡片写成 `"inline"`，原生模式写成 `"native"`。升级到支持内嵌默认值的版本后，先重载一次 MCP 服务。新版服务在新任务需要默认值时读取配置，编辑后无需重启。查询 `get_collaboration_guidance({"topic":"delivery"})` 的 `delivery.default_views` 可核对各平台的生效值，不会启动模型。

| 选择 | 新任务 | 续聊 |
| --- | --- | --- |
| 省略 | 按接收平台和全局配置选择 | 沿用上一轮，已关闭的网页不会自动重开 |
| `false` | 后台运行 | 切回后台。已经打开的只读页仍能看到同一会话的记录 |
| `true` | 本地只读页 | 复用只读页 |
| `"inline"` | 挂载内嵌卡片 | 优先复用，缺少可见且同步中的卡片时调用一次 `show_collaboration` |
| `"native"` | 使用接收方的原生界面 | 在同一原生会话中继续，窗口复用取决于适配器 |

`get_collaboration_guidance` 的 `topic: "permissions"` 可按 `recipient` 查询 `capabilities.native_view`。该字段只列出已接入的界面和系统。平台未接入或系统不支持时，显式选择原生显示会在创建任务前被拒绝。运行中显示或收取结果失败不会自动重发。事后可通过 `get_task` 选择总览或单会话只读页。

### 内嵌协作卡片

#### 挂载与显示

实时查看时，先发起不等待完成的任务，按返回的显示方式调用 [show_collaboration](#show_collaboration)，再用 `get_task` 等待结果。若在启动时已经等待完成，之后挂载的卡片会直接显示已有记录。

点实时卡片右上角或「协作回看」侧栏的齿轮打开设置。回看页无需选定会话就能调整「外观与阅读」和「模型权限」。按 Esc 或点 × 关闭。客户端允许 `localStorage` 时会记住显示偏好。[模型权限](#上下文和权限)由本地 MCP 单独保存。打开设置不会调用模型。

- **外观**默认选择「跟随客户端」。配色缺失或文字难以辨认时，暂用明暗灰阶，收到可用配色后自动恢复。手动选择的配色优先，包括「明暗灰阶」。纯白、浅灰、深灰、墨黑固定不变，松绿、靛蓝、琥珀、鸢尾随明暗变化。
- **阅读 → 默认展开提问**初始关闭。切换时立即更新已加载的普通提问，之后打开的轮次也沿用该选择。单独收起某轮后，实时刷新不会重新展开它。长提问全文可在「请求详情」里查看。私聊内容始终隐藏。
- **阅读 → 长回复折叠**默认显示 8,192 字符，可选 4,096、8,192、16,384、32,768 或「不自动折叠」。点「继续展开」只展开这一条，随后继续显示新内容。百分比表示已显示的内容占当前已生成正文的比例。此本地设置也适用于回看，独立于提问折叠，不影响模型的输出限制。
- **阅读 → 正文字号**默认使用客户端的 `--font-text-md-size`，缺失时用 14 px。可手动选择 12、14、16 或 18 px，按钮和侧栏字号保持不变。正文和代码优先采用客户端提供的无衬线和等宽字体。
- **阅读 → 减少动态效果**默认跟随系统。选择「始终减少」可关闭当前视图的动画和平滑滚动。

卡片通过 MCP Apps 读取背景色 `--color-background-primary` 和文字色 `--color-text-primary`。背景须不透明，半透明文字先与背景合成，再检查配色是否符合客户端指定的明暗模式，并保证辅助文字对比度至少为 4.5∶1。灰阶的明暗优先跟随客户端，未指定时跟随系统。

卡片的对话区固定为 320px 高，标题和输入区留在原位。打开时定位到最新回复，并加载此前最多 4 轮。上下滚动时每次最多再取 4 轮，页面同时保留最多 16 轮，可以继续翻页或点「回到最新」。翻阅历史不改变插话对象和投递轮次。长回答按需展开，「继续展开」旁显示已加载的原文比例。新回复只在贴近底部时平滑跟随，滚轮、触摸和键盘操作可中断。开启系统「减少动态效果」时直接定位。

每轮可展开请求详情（包括桥接注入）、工具、文件活动、用量和运行信息。新发起或续接的内嵌任务沿用只读页的工具详情存储与脱敏规则。工具列表优先用已记录的简短参数显示动作和对象，长参数在展开后补充。点开单项才取回留存的参数和输出。默认给出结果摘要，展开「原始记录」可核对留存原文。摘要只使用本地规则，不调用模型。旧任务不会补录。工具数量为 0 表示没有收到工具事件，不能据此断言平台没有调用过工具。私聊详情不能从卡片读取。

卡片将生成中的回答按 Markdown 排版，支持 Antigravity ACP（`agent_message_chunk`）、agy 后台模式（`agent_response.text_delta`）和 Codex App Server（`item/agentMessage/delta`），约每半秒合并更新一次。生成结束后以平台返回的最终正文为准。`codex exec` 只显示最终回答。

卡片支持标题、列表、表格、引用、代码块和脚注。点「继续展开」后，卡片会把新旧片段合在一起重新排版，跨页的表格或代码块可能到下一页才显示完整。宽表格和代码块可横向滚动，代码不做语法高亮。进度和错误提示按纯文本显示。

卡片和侧栏回看共用公式排版。公式定界符配对后即可显示。支持行内 `$…$`、`\(…\)`，独立公式 `$$…$$`、`\[…\]` 和常用数学环境。使用随页面提供的 Temml 生成 MathML，无需联网或改写历史。行内代码和普通代码块保留原样，标为 `math` 的代码块按公式处理。无法解析的公式保留原文。

公式按所在段落字号的 1.21 倍排版。卡片、回看页和独立网页优先使用本机的 Latin Modern Math，页面内置常用字符子集，缺少的符号由系统数学字体补齐。

客户端支持 `ui/open-link` 且正文已加载完整时，点击 HTTP 或 HTTPS 链接会请求客户端打开网页；正文尚未展开完整或客户端不支持时，链接仅供查看。图片只显示文字说明，脚注在卡片对话区内跳转。

#### 文件引用

卡片、回看和独立网页把本地文件链接显示为文件名和位置，例如 `Icon.cpp:324`。点击后可查看或复制路径和起始行列。系统限制剪贴板时可以选中文字手动复制。支持 Markdown 中的 `file:///`、绝对路径、项目相对路径、VS Code 和 Cursor 文件链接，以及 `#L10-L15`、`#L10C3`、`:10:3` 等位置写法。代码示例保留原文。识别和显示引用不读取磁盘文件。

**可选的 VS Code 定位**　仅在受信任的本机 MCP 服务环境中把 `AI_COLLAB_VSCODE_ROOT` 设为允许使用的项目目录绝对路径，确保服务可直接执行 `code`，重载服务并重新打开页面。移除该变量并重载即可关闭。未设置时不注册打开工具。独立网页始终只提供位置。

在支持侧栏回看的客户端中，点已完成的公开回答里的文件引用，再选「在 VS Code 中打开」。服务会核对卡片所属会话、回答中的引用、任务工作目录和文件的真实路径。只有工作目录位于允许范围内且文件在工作目录内时才调用编辑器。文件必须已经存在。行号范围定位到起始行。目录越界、私聊和缺失文件不允许打开。

此选项授权接入该服务的本机客户端发起打开请求。卡片密钥和仅供应用使用的工具标记无法证明调用者是本人。请勿在不受信任或多人共用的客户端上开启。

#### 暂停与恢复

实时卡片通过当前 MCP 进程内的随机标识绑定一个会话。普通卡片在任务结束且没有待审批、排队或投递操作时，右上角开始 35 秒倒计时。到期后随当前等待返回暂停同步。点圆箭头可刷新或恢复。暂停或关闭卡片不会停止任务，也不会撤回排队消息。

点倒计时、向右拖动开关，或在「外观与阅读」打开「保持同步」，即可锁定同步。点锁或向左拖动恢复空闲暂停。开关也支持左右方向键。设置只对本卡生效。Antigravity 右侧面板接入实时后、客户端明确标识为侧栏或画中画时默认开启，其他卡片默认使用空闲倒计时。

每张可见卡片最多保留一个等待请求。文件变化时立即返回，平时最长等待 12 秒。开启「保持同步」的卡片空闲时，如果本机支持文件监听，最长等待 20 秒。页面隐藏后，已有等待可自然结束，期间不再发起新请求。恢复可见时自动刷新。同步不会调用模型。

如果原卡片已暂停、滚远或找不到，发起方可在 `continue_task` 后用返回的新 `task_id` 调用一次 `show_collaboration`，将同一会话挂到当前消息下。上轮结束已满 35 秒时，`view_hint` 会提示旧卡可能已暂停。服务无法判断宿主视口或用户是否刚刷新，已有可见且同步中的卡片就继续用。重挂不会重发任务，也不会自动关闭旧卡。

每个进程最多保留 32 张卡片，超出时回收空闲项。原卡片被回收或 MCP 服务重启后，需用已有任务 ID 重新挂载。卡片查看不启动模型，客户端对界面调用的确认行为以实际版本为准。

#### 卡片插话与撤销

挂载时如需更新发起模型，可用 `initiator_model` 仅覆盖卡片显示。省略时依次使用会话已记录的名称、当次请求提供的模型信息。都没有则显示「发起方」。接收模型优先显示 CLI 回报的型号，未回报时显示调用型号。双方同名时附上角色。「运行信息」分别列出挂载时填写的发起方、请求模型、调用型号和 CLI 回报。

「发给」可选发起模型、接收模型或双方。「回答」只能指定其中一方，也可选仅同步。发起方的消息通过宿主 `ui/message` 提交，静默更新通过 `ui/update-model-context` 提供最近四条补充，供后续对话使用。能力不足的组合会禁用。两端分别显示投递状态。发起方客户端接受请求后显示「已提交」，无法确认模型是否已读。若一方失败不会自动重发。接收方的静默补充只保存一条，随下一轮公开请求附送，不能覆盖已有通知。收件范围控制本次投递，同一系统账号下的本地记录和后续引用不受隔离。涉及保密内容仍应使用独立交互入口。

**双方同步**　发给「双方」时，只有「回答」选中的一方会收到回答请求。指定接收方回答时，发起方客户端收到的补充供后续对话使用。「已提交」不代表发起模型已读，也不会唤醒它来监督或叫停本轮。指定发起方回答时，接收方在下一轮公开请求中收到补充。若接收方仍在运行，给它的补充会先排队，本轮成功后才保存。「仅同步」不会要求任何一方回答。

**停止本轮**　可输入卡片右上角的「停止本轮」会立即请求停止接收方当前的公开轮次。卡片先显示「正在停止」，收到取消结果后显示「已停止」。已停止的轮次不会触发排队的续聊。已完成的操作不会回滚，已投递的消息无法撤回。若请求到达时本轮已经结束，保留实际结果，不会影响下一轮。只读卡片、侧栏回看和私聊轮次没有停止按钮。已通过本人入口接管时，请在该入口停止。

**发送前 5 秒**　卡片和本人入口的消息编辑器都支持撤销保留草稿，或点「立即发送」。可用 Ctrl/Cmd + Enter 开始、Esc 撤销。等待期间消息只在页面内，编辑、切换对象或轮次变化会取消。重载或关闭页面会丢失未发草稿。本人入口新建独立会话的首条消息也有相同的撤销窗口。控制命令和模型发起的任务不经过这个倒计时。

**本轮插话**　可输入卡片指定接收方回答，或本人入口选择定向补充时，正在生成的公开 Codex App Server 轮次会显示「本轮插话」。发送前复核控制权、模型许可和目标轮次。用 [`turn/steer`](https://learn.chatgpt.com/docs/app-server#steer-an-active-turn) 指向原生线程和当前轮次。沿用本轮权限，最多 4,000 字符，每轮最多受理 16 条。平台回执只表示受理，插话与原提问共用本轮回答，可能增加推理用量。已受理的内容保留在原生历史、卡片和本机记录。投递失败或轮次过期不会自动重发或改为续聊。仅同步、指定发起方回答和私聊均不会触发同轮引导。

**下一轮**　原轮结束后请接收方回答会发起新一轮，消耗其额度。展开「下轮权限」可查看工作区、上下文、工具和适用的命令联网范围。工具变化直接显示在折叠行。例如本轮临时指定 `web:false` 后，下轮可能恢复网页读取。启动前再次检查授权。可直接在卡片[申请调整权限](#调整权限与实时审批)。若原有授权在预览后扩大，需先刷新核对。

- **排队中**　未使用同轮插话时，每张卡片可排队一条消息。原轮成功后执行，启动前复核权限和会话状态。点「撤回排队」可取消。关闭卡片不会撤回，重启 MCP 会丢失尚未投递的排队消息。
- **已保存**　接收方的静默补充保存在本机。重新挂载同一会话的可输入卡片后，仍可点「撤回同步」。只可撤回来自卡片的待同步消息，旧卡片上的过期操作不会删除后来保存的新消息。
- **已附在请求中**　下一轮公开请求带上补充后，可在该轮「运行信息」核对。此时已无法撤回。两种撤回都不影响已提交到发起方的内容。

卡片按普通续接权限执行，来源记为 `card`，不授予本人操作权限。私聊、接管等仍使用独立入口。

### 侧栏协作回看

从支持全局入口的客户端打开「协作回看」，选择最近创建的会话，或输入完整的会话 ID 或任务 ID。页面从最新轮次开始显示，按需向前翻阅、展开长回答或查看工具详情。回看不发起模型请求，也不会把记录附到当前聊天。

| 客户端 | 入口与范围 |
| --- | --- |
| Codex 桌面端 | 如果左侧栏没有单独显示「协作回看」，打开 **More → 协作回看**。这里可查各平台的本地协作记录。侧栏中的「协作」[原生线程分组](#codex-原生协作)只收纳符合条件的 Codex 线程。 |
| Antigravity App | 在 [Plugins → 协作回看](antigravity-replay.md) 打开同一页面。 |
| 没有全局入口的客户端 | Antigravity 可单独提供[右侧入口](antigravity-replay.md)。也可使用内嵌卡片或[单页查看](#单页查看)。CLI 本身没有侧栏。 |

- **跨客户端查看**　只要两个服务使用相同的状态目录、可读副本目录和[历史空间](#历史空间与单会话清理)，就能回看任一方发起的公开协作，包括后台任务。各客户端中未通过本服务发起的普通聊天不会被导入。
- **切换分类**　在「最近」「项目」「已归档」「回收站」之间切换时，搜索框始终可见，已输入的内容会保留。打开其他会话时列表保持原位。点侧栏齿轮调整[显示设置](#内嵌协作卡片)。
- **刷新**　「刷新列表」更新目录，会话右上角的刷新按钮重新定位到最新轮次。切回页面不会自动刷新。需要实时跟进时用[内嵌卡片](#内嵌协作卡片)。
- **私聊**　历史中的私聊轮次只显示占位，不提供正文或工具详情。最新轮为私聊时，回看暂时不能打开整个会话。私聊内容请从[本人入口](#用户交互入口)查看。
- **记录缺失**　列表每页最多核对 20 个首轮任务。点击「加载更多」查看较早会话，索引缺失时可输入完整 ID。看不到新入口时先确认客户端已重载新版服务，旧页面需要重新打开。

#### 整理本地历史

- **项目**　按会话最初的工作目录归组「最近」中的记录。同名目录会分开显示。点「新建项目」后，可把会话拖到项目上，收起的项目也能接收。也可选 **··· → 移到项目**。选择「按工作目录自动归组」可撤销手动分类。移除自建分组后，其中的会话回到原工作目录分组。分类不移动文件、不改权限或原生线程。
- **查找会话**　输入标题、项目、模型或会话 ID，点星标仅看收藏。搜索、计数、项目和收藏都以已加载的页面为准。点「加载更多」纳入更早的会话，也可输入完整会话或任务 ID 后按回车直接打开。窄屏一次显示列表或正文，点「目录」返回。
- **会话操作**　点 **···** 可收藏、改名或复制会话 ID。清空回看标题可恢复原名。「查看位置与复制路径」按需显示可见的最新任务 ID、工作目录，以及可读副本 `README.md` 的相对路径和绝对路径。相对路径以协作记录目录为起点。客户端阻止剪贴板时可手动复制已选中文字。归档、移到回收站和恢复均保留整理信息。

在侧栏点会话旁的 **···**。操作对共用同一历史空间的客户端生效。另一端已打开的页面可手动刷新。回看页不能发消息或编辑对话正文。

- **归档**将会话从「最近」移到「已归档」，点「取消归档」即可放回。仍能按 ID 打开，原通道的续聊能力不变。归档不释放磁盘空间。
- **移到回收站**前会确认一次，范围包括该会话所有本地轮次、私聊记录、工具结果和可读副本。操作前请等待正在运行的任务结束，处理待发消息并解除接管。会话在回收站内不能打开或续聊。选择「恢复到最近」可恢复原 ID 和轮次关系。
- **永久删除**只删除 MCP 回收站中选定的会话。**清空回收站**会删除本次预览范围内的所有会话，包括其他页。两者都需重新确认。预览列出轮数、涉及的私聊轮数和预计可释放的文件大小，实际释放空间由文件系统决定。MCP 回收站独立于系统废纸篓，不会自动清空。
- 以上操作保留原生会话、ACP 配置目录、宿主聊天、外部导出和备份。防止重复请求所需的最小 ID 索引仍保留。请使用能将应用元数据与模型输入隔离的可信客户端。

<p align="center">
  <img src="../assets/restore-history.zh-CN.gif" width="860" alt="将示例审查会话移到回收站，选择「恢复到最近」，再从「最近」打开同一段审查记录。">
  <br>
  <em>在「回收站」点会话旁的 ···，选择「恢复到最近」，再回到「最近」打开原会话。</em>
</p>

### 单页查看

**仅看一条会话**　用 `get_task({"task_id":"…","view":"conversation"})` 获取单独的只读链接。它能回看该会话的历史和后续轮次。实时推送和重连回放都限于这一条会话。该页已连接时返回 `view_reused`。此参数只适用于 `get_task`，不修改启动偏好，也不会把会话加入总览。若一开始就不希望它出现在总览，新建任务时指定 `view:false`。后来明确选入总览，原单会话链接的范围仍保持不变。

**总览**　`view:true` 复用已选会话的只读页。首次查看建议让 `start_task` 立即返回，宿主打开一次 `view_url`，再用 `get_task({"task_id":"…"})` 等一次回答。已在等待中的调用会在返回时提供链接。若页面已连接，新任务会立即显示。

- 同一会话的 `continue_task` 自动跟随。想在同一页看另一场协作时，新任务也设 `view:true`。页面顶部可切换已指定的会话。只有收到 `view_url` 才需要打开，`view_pending` 表示正在打开，`view_reused` 表示页面已连接。
- 查看已有会话调用 `get_task({"task_id":"…","view":true})`，默认立即返回状态和展示信息，不重复返回正文。要同时取答案仍可显式等待或要求正文。显示失败只返回附加字段 `view_error`，保留任务 ID，勿重新发起任务。
- 页面显示指定会话的各轮问题、最终回答和错误。大回复完整显示，主 AI 仍按原有长文规则接收。工具详情和参考材料可能包含本地路径或敏感内容，请保管好链接。该页面没有发送消息、启动 CLI 或任意读取文件的入口。
- 同一状态目录共用一个按需启动的进程，只监听 `127.0.0.1`。本地文件变更触发更新，页面用 SSE 接收。连接全部断开约 90 秒后进程退出，记录与原生会话保留。进程退出后按原范围重新获取链接。宿主自行决定在哪个面板打开链接。

本机 agy 1.6.3 的 `--server` 与 `--hub`、后台 `stream-json` 均不能组合。实测原生 Hub 在后台任务完成前打开时可能只保留问题。只读页独立于 Hub，无需启动第二个 agy 实例或读取浏览器。

### 协作对话与文件活动

宿主没有内嵌面板时，可把完整链接放入同一台机器的浏览器。链接含本地访问凭据，请勿转发。标题使用会话名，发起方、用户本人和接收方分别署名。

每条会话先显示最近最多 8 轮。长问答会减少当页轮数，单轮长答仍完整显示。点“加载更早的消息”向前翻页。网络短暂断开后，若服务和内容都没变，页面自动重连时跳过问答回放。刷新页面会重新载入近期消息。查看历史和展开面板都不启动 CLI，也不会将页面内容回传给模型。

请求详情、工具和文件活动分别在展开时读取本机记录。单会话链接仍只能看选中的会话，私聊详情只在本人入口显示。

- **请求详情**列出原始提问、桥接注入、显式上下文、实际发给 CLI 的请求文本和已记录的启动参数。普通任务以本轮保存的拼接顺序和字段还原，不需要再次向模型发送。这里能核对本桥接器的输入。原生客户端在内部追加的消息、服务端指令和私有推理不可见。未采集的历史内容不会用新版规则补写。
- **工具**汇总 CLI 公开事件。相同调用 ID 的开始和结束合并为一条。工具名、状态及时间随新任务保存。启动时 `view:true` 还保存启动参数和可用的工具输入输出，续聊继承该选择。仅事后打开页面无法追溯此前未保存的详情。工具输出只反映 CLI 实际报告的内容。敏感字段会做有限遮盖，仍应按私有资料保管。每轮最多保留 128 条调用，每项输入或输出最多 16,384 个 UTF-16 码元，累计最多 262,144 个。超出部分在界面标记。这个限制不裁剪问答。
- **文件活动**列出已保存的文件工具事件中明确给出的路径、动作和状态，每轮最多 128 项。失败的读取仍标为失败。页面不打开这些文件，也不从命令或回答推测读取行为。没有记录时，无法判断对方是否看过该文件。
- **用量**按 CLI 的原始口径展示 Token、缓存和统计范围。**运行信息**含本轮工作目录、权限、请求模型、运行参数、原生会话和时间。**原文**和复制保留 Markdown 源文本。
- 问答支持中英文 Markdown、嵌套列表、任务列表、引用、表格、脚注、链接、代码高亮和 TeX 公式。`$…$`、`$$…$$`、`\(…\)`、`\[…\]` 及常用独立数学环境使用本地 MathML 渲染。未识别的公式保留源码。原始 HTML 作为文本处理，外部图片只显示链接。
- 右上角 **Aa** 提供正文和代码字号滑条。跟随模式读取本机 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中 `desktop` 下的 `sansFontSize`、`codeFontSize` 和两套主题字体。未设置字号时沿用本机 Codex 版本的默认 14/12 px。字体不可用时由系统回退。配置变化时本地页面更新，不更改 Codex 设置。独立调整保存在当前页面来源的本地存储中。

### 页面内部工具

这些入口供 MCP Apps 页面和宿主使用。模型要显示会话时使用 [show_collaboration](#show_collaboration)，无需直接调用下表中的工具。

| 页面 | 工具 | 注册条件 |
| --- | --- | --- |
| 内嵌卡片 | `inline_event` 同步进度和读取详情，`inline_message` 发送或撤回插话 | 服务注册卡片时提供，宿主可能隐藏 |
| 侧栏回看 | `replay_collaboration` 打开全局页面，`replay_event` 查询记录、位置和模型偏好，`replay_manage` 保存模型偏好并处理项目、标注、归档和回收站操作 | 支持全局入口的 Codex 或 Antigravity 客户端。右侧面板也使用后两个工具 |
| 右侧协作面板 | `pane_collaboration` 打开目录，`pane_connection` 接入或断开一张实时卡片 | 声明 `aux_pane` 的 Antigravity 客户端 |
| 文件引用 | `open_file_reference` 在编辑器中打开已引用的位置 | 支持侧栏入口且用户配置了 `AI_COLLAB_VSCODE_ROOT`，仅由用户点击触发 |

## 用户交互入口

由本人在项目目录启动。使用与 MCP 一致的状态目录、模型策略、CLI 和登录环境。首次使用前构建这一版本，所有共享该目录的进程和查看器都应更新。旧版本不识别接管标记和私聊字段。

```sh
npm run interact -- <任务ID> [其他任务ID …]
```

把占位符替换成 1–8 个已存在的任务 ID，用空格隔开。每个 ID 授权所在会话的历史和后续轮次。打开终端给出的本机链接，在标题处切换会话。核对接收端、模型、会话 ID 前缀、当前轮次及权限。本人链接包含操作凭据，切勿贴给 AI 或其他人。工具返回的 `view_url` 无法升级为本人链接。身份依据是持有该链接，不能区分同一系统账号下能直接读取状态或另启本机进程的人。

| 操作 | 递送与影响 |
| --- | --- |
| 定向补充 | 沿用原会话、模型和任务权限。支持[本轮插话](#卡片插话与撤销)的公开轮次在生成时可直接纠正，结束后再发会新开一轮。 |
| 排队至下一轮 | 忙时输入只保留为草稿。显式排队后，每个会话最多一条，可撤回。仅在当前轮成功结束后复核目标、权限和模型许可。遇到禁用、超时、取消、轮次变化或容量不足会停下，不自动重试。 |
| 公开同步 | 手动勾选已停止的目标会话，每个目标最多一条待同步通知，最长 4,000 字符。逐个显示结果，可撤回。随下一次公开请求作为用户通知附送，`route.notice.reply_required` 为 `false`。保存通知不会启动 CLI。待同步期间先处理通知再私聊或压缩。 |
| 私聊 | 直接在所选原生上下文续接一轮，在后台执行。共享页、MCP 及导出记录隐藏本轮正文、工具详情和错误。本人交互入口可回看。交还前阻止普通续接和压缩。 |
| 接管与交还 | 接管仅保留后续操作权，在途生成继续。其他入口无法续接、压缩或取消。需要停止本轮时另点“停止生成”。先撤回待发消息再切换控制权。接管持续到明确交还，进程退出后可重新打开本人入口交还。 |

**私聊的范围**　原生服务和本地任务文件仍保留内容。有权查看该会话的其他本人入口也能看到。恢复公开会话后，模型可能引用原生历史，交还前需确认这一点。本功能不提供严格保密或系统账号隔离。需要独立上下文时请勿在原会话私聊。

关闭页面不会取消已发任务。最后一个连接断开后，进程约 90 秒退出，期间已排队的消息仍可能发出。要阻止发送，请先撤回并核对状态。终端按 `Ctrl+C` 可关闭本次入口并使链接失效。未执行的队列只在进程内保存，已保存的公开通知随本地任务保留。重连仅回放，不重新发送。

### 会话与独立请求

在本人入口点输入区的“会话”。标题处可以切换本窗口的会话。历史按需加载，点各轮“用量”可核对当时的统计范围。会话面板显示打开时最近一轮的报告，整段会话、单轮和最后一步的数据不可直接相加。平台没有报告时保留未知。

| 操作 | 历史与权限 | 调用影响 |
| --- | --- | --- |
| 继续原会话 | 关闭面板，用“定向补充”续接原生 ID，沿用原模型、档位和权限。单次任务不可续接 | 明确发送时新开一轮 |
| 压缩上下文 | 仅在适配器支持当前上下文且可续接时开放。可填写重点的平台会显示输入框。保留本机记录，改变原生模型后续可见的历史 | 确认后才执行，可能消耗额度。等待平台报告手动压缩已完成。不会自动改变上下文模式或改用另一种压缩 |
| 设置新会话 | 沿用平台和工作目录。重新选择获准模型，默认只读、无附加能力。可选范围不超过原会话。干净模式仍可能读取工作目录中的文件 | 点“发送并新建会话”后可在 5 秒内撤销或立即发送，从第 1 轮开始。原会话、草稿、排队消息和材料不转入 |

新会话使用单独的输入框，以用户本人身份发送。页面不会代选默认模型，选择后才查询档位。支持的来源有本机模型缓存、CLI 帮助和平台模型列表。未选档位时由 CLI 决定，不套用桥接器保存的旧会话参数。可按平台选择单次历史，单次来源不能升级为可续接。每个本人窗口合计最多 8 条会话。新会话会留存可用工具详情，记录可在本机查看，不具备不同系统账号之间的隔离。

只读链接不能执行上述操作。模型许可在执行时重新核对。如果页面未收到确认，先核对任务和历史，避免重复发送。

## 状态、并发与恢复

每项任务由独立后台 worker 运行。客户端断开、关闭 MCP 连接后任务继续执行；重新连接并使用任务 ID 即可查询或取消。两个客户端使用同一个状态目录时共享任务和并发限制，不需要额外守护进程或数据库。

源码版默认状态保存在项目 `.state/`，独立运行包默认使用 `~/.local/state/ai-collab-mcp` 并把可读记录放在其中的 `conversations/`。跨版本切换见[升级与停用](portable.md#升级回退和停用)。两种安装方式都可用 `AI_COLLAB_STATE_DIR` 改到其他目录。目录和任务文件分别以 0700、0600 创建；输入材料、结果和错误保存在本机，不自动删除或上传。将两个客户端指向同一份源码即可默认共用状态目录。源码副本不同则需显式配置相同的 `AI_COLLAB_STATE_DIR`。

在共享锁内，服务按任务目录核对 `.state/.closed-v1`。索引只保存已结束的任务 ID 和创建时间，缺少索引时自动从任务文件重建。启动、续接和控制只检查未收录任务，列表按需加载最近 20 项。列表遇到损坏的记录会报告数量和最多 5 个 ID。已确认结束的记录损坏不影响调度，无法确认是否还在运行的记录会阻止新任务，避免遗漏写入冲突。

后台进程仅在进度变化时更新状态文件，常规进度写入间隔至少一秒，终态直接保存。单条事件最大 8 MiB，整轮标准输出与错误输出合计最多 64 MiB。超限会明确报错，不把不完整结果标成成功。

worker 异常退出后，下次查询会把任务标成失败，不自动重试。系统重启不会恢复未完成计算；原生 CLI 会话是否可恢复由对应平台决定。突然强杀 worker 可能留下其 CLI 子进程，此时应在系统进程列表中核对，不能将“失败”理解为所有进程均已退出。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `AI_COLLAB_HISTORY_SCOPE` | 未设置 | 宿主选择的[历史空间](#历史空间与单会话清理)，仅改变本地记录范围 |
| `AI_COLLAB_STATE_DIR` | 源码版 `.state/`，独立包 `~/.local/state/ai-collab-mcp` | 所有客户端共用的本地状态目录 |
| `AI_COLLAB_CONVERSATIONS_DIR` | 源码版项目 `conversations/`，独立包或指定状态目录时为状态目录内的 `conversations/` | 供人查看的 Markdown 记录目录，与模型上下文分开 |
| `AI_COLLAB_MODEL_POLICY_FILE` | `~/.config/ai-collab-mcp/model-policy.json` | 由使用者在宿主配置中指定的绝对路径；任务参数不可覆盖，共享任务的客户端应使用同一策略 |
| `AI_COLLAB_LOCALE` | `auto` | 本服务的[界面语言](#界面语言)，可用 `en` 或 `zh-CN` 固定语言。 |
| `AI_COLLAB_VIEW_DEFAULTS_FILE` | `~/.config/ai-collab-mcp/view-defaults.json` | 可选的显示配置绝对路径，独立于模型开关 |
| `AI_COLLAB_INLINE_RESULT_CHARS` | `8000` | 自动回传全文的体积阈值；正安全整数，不是生成长度限制 |
| `AI_COLLAB_MAX_CONCURRENT` | `2` | 活跃任务上限，允许 1–8；共享状态的客户端应使用相同值 |
| `AI_COLLAB_CODEX_BIN` | `codex` | Codex 可执行文件路径 |
| `AI_COLLAB_CLAUDE_BIN` | `claude` | Claude 可执行文件路径 |
| `AI_COLLAB_AGY_BIN` | `agy` | Antigravity CLI 可执行文件路径 |
| `AI_COLLAB_DSH_BIN` | `dsh` | DeepSeek Harness 可执行文件路径 |
| `AI_COLLAB_DSH_ENV_PASS` | 空 | 额外传给 DSH 的变量名 |
| `AI_COLLAB_VSCODE_ROOT` | 未设置 | [允许定位文件的项目目录](#文件引用) |
| `AI_COLLAB_CODEX_ENV_PASS` | 空 | 额外传给 Codex 的变量名 |
| `AI_COLLAB_CLAUDE_ENV_PASS` | 空 | 额外传给 Claude 的变量名 |
| `AI_COLLAB_AGY_ENV_PASS` | 空 | 额外传给 Antigravity 的变量名 |

### CLI 环境与诊断

启动、续接、原生控制以及 CLI 模型和档位查询按平台筛选子进程环境。服务保留系统路径、用户目录、区域设置、常用代理和 CA 证书变量。Codex 沿用 `CODEX_HOME`，Claude 沿用 `CLAUDE_CONFIG_DIR`，Antigravity 沿用 `AGY_CONFIG_DIR`。各自常用的认证变量随对应平台传入。Claude 启用 Bedrock、Vertex 或 Foundry 时，按对应开关传入云端认证设置。完整清单见 [cli-environment.ts](../../src/cli-environment.ts)。

自定义网关、登录工具或代理需要额外变量时，在 MCP 服务环境中指定对应的 `*_ENV_PASS`。例如 `AI_COLLAB_CODEX_ENV_PASS=MY_GATEWAY_KEY,MY_GATEWAY_URL` 允许 Codex 读取宿主已提供的这两个变量。只列变量名，不填密钥。名单不支持通配符、任务参数或桥接内部的 `AI_COLLAB_*` 变量。修改后重新加载服务。已放行的变量也可能被该 CLI 启动的子进程继承。环境筛选不限制原生 CLI 自行读取的配置、凭据文件或 hooks。

错误诊断与工具记录会遮盖常见的凭据字段、Bearer 令牌、含认证信息的网址和部分密钥格式。CLI 标准错误最多截取开头 12000 个 UTF-16 代码单元，脱敏后保留末尾最多 6000 个。普通提问、补充材料和成功回答保留原文。未标记的敏感文字仍可能留存，分享前请核对。旧记录不会自动改写。

## 参考

- [Claude SDK 原生手动压缩](https://code.claude.com/docs/en/agent-sdk/skills#compact-history-with-compact)
- [Codex 原生 thread 压缩](https://learn.chatgpt.com/docs/app-server#trigger-thread-compaction)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [esbuild 打包与构建选项](https://esbuild.github.io/api/#bundling)
- [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Claude Code 程序调用](https://code.claude.com/docs/en/headless)
- [Claude Code CLI 参数](https://code.claude.com/docs/en/cli-reference)
- [Claude 用量与累计值](https://code.claude.com/docs/en/agent-sdk/cost-tracking)
- [Claude SDK 用量口径更新](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md)
- [Codex CLI 用量事件实现](https://github.com/openai/codex/blob/main/codex-rs/exec/src/event_processor_with_jsonl_output.rs)

实现使用官方 SDK 和 CLI；本项目的任务管理、上下文策略和目录写入冲突检查属于自定义部分。
