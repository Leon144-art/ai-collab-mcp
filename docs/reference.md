# 工具与配置参考

[快速开始](../README.md) · [模型开关](#模型开关) · [接入客户端](#接入客户端) · [任务工具](#发起方准备与任务管理) · [会话与用量](#会话历史与用量) · [权限](#上下文和权限) · [显示与记录](#查看问答记录) · [状态和环境变量](#状态并发与恢复)

示例中的平台和模型仅用于说明参数。源码路径相对仓库根目录。

按工具查阅 [get_collaboration_guidance](#get_collaboration_guidance按需) · [start_task](#start_task) · [get_task](#get_task) · [continue_task](#continue_task) · [control_session](#control_session按需原生操作) · [cancel_task](#cancel_task)

## 模型开关

外部策略文件默认为 `~/.config/ai-collab-mcp/model-policy.json`。服务只读该文件；首次安装时由使用者参考 [策略示例](../examples/model-policy.json) 创建，运行时不会自动创建、修复或启用。初始总开关为关闭：

```json
{
  "version": 1,
  "enabled": false,
  "models": {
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

## 接入客户端

构建后，在安装目录运行 `node scripts/client-config.mjs codex`、`node scripts/client-config.mjs claude` 或 `node scripts/client-config.mjs antigravity`。脚本将本机 Node 与入口绝对路径填入对应模板，只输出配置。把 `ai-collab` 条目合并到目标客户端，保留其他配置。手动填写可参考 [Codex](../examples/codex.toml)、[Claude Code](../examples/claude-mcp.json) 或 [Antigravity](../examples/antigravity-mcp.json) 模板。宿主找不到对应 CLI 时按需补充文末的环境变量。

也可以从 Claude Code 临时加载示例，启动新会话：

```bash
claude --mcp-config /absolute/path/to/local-claude-mcp.json
```

项目同时提供 portable `plugin.json` 和 `mcp.json`，供支持该格式的宿主加载。普通 MCP 接入不需要安装插件。`${PLUGIN_ROOT}` 的展开取决于插件宿主，直接注册 MCP 时使用示例中的绝对路径。

接入后应能发现 `get_collaboration_guidance`、`start_task`、`get_task`、`continue_task`、`cancel_task`、`control_session` 六个工具。接入操作不会由本项目自动执行。

## 发起方准备与任务管理

### get_collaboration_guidance（按需）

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

已清楚合作安排、只需某类信息时，设置 `topic`：`targets` 查询获准型号，`observations` 查询双方观察，`models` 查询参数格式和许可策略，`efforts` 查询指定模型的思考强度，`permissions` 只返回平台能力及约束说明，`delivery` 说明结果等待和客户端超时要求。例如：

```json
{"initiator":"codex","recipient":"claude","topic":"observations"}
```

观察文件可选。已有观察保留原文、来源和确定性，其他主题不读取观察。模型主题使用 `include_model_config:true` 时才读取本地模型默认值。`topic`、单项 `capability` 和单项 `operation` 互斥；省略这些选择项仍可获取原有完整信息。

能力查询同时提供模型参数格式。需要查看已有模型默认值、按模型保存的设置和本地已知模型时，可显式请求：

```json
{"recipient":"claude","include_model_config":true}
```

该查询只读取白名单模型字段。Antigravity 还会调用 `agy models` 获取型号。查询不读取项目代码，也不发起模型对话。本地记录不能证明当前账号有权使用某个模型。

发起方据此交代自洽的任务、必要材料、范围和具体要求。完整观察和选人理由默认留在准备环节；任务本身需要讨论或校准观察时，可有针对性地提供相关条目。

### start_task

启动一次任务，默认立即返回任务 ID。平台和角色按任务选择。

```json
{
  "provider": "claude",
  "cwd": "/absolute/path/to/materials",
  "model": "claude-opus-5-5",
  "prompt": "检查 cwd 中的 derivation.md。返回具体错误、理由及仍需核实的条件。只审查，不修改。"
}
```

必填项是 `provider`、`model`、`cwd`、`prompt`。`cwd` 必须是已存在的绝对目录。默认只读、干净上下文、可恢复会话、10 分钟超时，每轮需显式发起。

需要防止首轮重复启动时，调用方可在发送前生成一个 UUIDv4，作为 `request_id`。桥接器用其小写形式作为首轮 `task_id`。同一状态目录中已经占用的 ID 会被拒绝，即使正文变化也不会重发。连接断开后用这个 ID 查询 `get_task`。省略时由桥接器随机分配，每次新建独立任务。删除本地状态后无法依赖旧 ID 去重。

通常省略 `session_name`，由原生客户端处理会话名称。只读页用首条提问的开头作为预览。用户指定了标题就沿用。需要自拟标题时，简短、自然地说明任务即可，是否写出参与者按需决定。

自定义标题限单行，最多 80 个 UTF-16 码元，会出现在会话列表、本地记录和只读页中，对方也可能看到。可恢复会话首次启动时，Claude Code 使用 `--name`，`codex exec` 和 `agy` 在首条消息前加上 `【主题】`，原生客户端决定最终标题。续聊不重发标题，也不覆盖手动改名。命名不额外调用模型。

启动和续接默认只回传 `task_id` 与 `status`，详细参数保存在任务中。

桥接器不设置会话总轮数上限或闲置过期时间，旧记录里的 `maxRounds` 也不再限制续接。每一轮仍需显式调用 `continue_task`，不会自动讨论。并发上限默认 2；满额时明确返回错误，不悄悄排队或重试。

### 模型参数

| 参数 | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| `model` | 原生模型 ID | 优先给完整 ID。简称按本机显式映射或唯一匹配解析 | 原生模型 ID，保留已有的档位后缀 |
| `effort` | 从本机模型目录按 ID 查档位 | 从 `claude --help` 读 CLI 选项 | 从 `agy --help` 读 CLI 选项，按需结合 `agy models` 查看变体 |
| `verbosity` | `low / medium / high` | 不支持。`--verbose` 控制日志 | 不支持 |
| `reasoning_summary` | `auto / concise / detailed / none` | 不支持 | 不支持 |
| `auto_compact_tokens` | 原生历史压缩阈值 | 原生 `--autocompact` 阈值，100,000–1,000,000 | 不支持 |
| `inherit_model_config` | 默认读取白名单设置 | 默认读取按模型保存的设置和相关模型环境变量 | 默认读取本地模型设置 |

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

Codex 按文件变化刷新 `models_cache.json`。CLI 帮助按进程缓存 5 分钟，使用绝对路径时也检查可执行文件变化，查询失败后 5 秒内不重试。`agy models` 的缓存为 60 秒，只在主动查询档位或发现型号时使用，可能需要联网。启动任务不拉取远端型号列表，续聊复用首轮快照。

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

`get_task` 设置 `details:true` 时，`model_parameters` 返回传给 CLI 的模型参数、来源和是否捕获快照；`reported_model` 仅在 CLI 实际报告时填写。CLI 自行决定而未报告的值保持未知；已保存设置不等于账号可用性，也不等于平台政策不会限制 effort。精确比较应显式指定完整模型 ID 和 effort。

当前范围是上述模型控制项。`temperature / top_p / max_tokens` 等原生 CLI 未暴露的 API 参数，以及尚未接入的 fallback、结构化输出等独立功能，都会被严格参数校验拒绝，不做任意配置透传。

必须有已验证的底层读取边界时，可显式设置 `require_verified_read_boundary: true`。服务在工作目录检查、任务落盘及 CLI 启动前核对能力；不满足就报错，不改用提示词代替。当前 Codex 未接入读取白名单，Claude 的原生目录拒读尚未专项实测，因此两者都会被该条件拒绝。

该字段不等于文件白名单：当前仍不接受 `allowed_read_paths` 等未实现参数。启动与追问采用严格参数校验，不会静默丢弃这些字段。追问保持原任务条件；已经看过的材料不能靠新提示撤回。

### get_task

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

运行中默认只返回状态。停止后的回答不超过 8,000 字符时直接返回全文；超过阈值时先返回 `output_total_chars`、`result_index` 和读取提示，不先截取正文开头。阈值可通过宿主环境变量 `AI_COLLAB_INLINE_RESULT_CHARS` 配置，只影响首次回传方式，不限制生成长度。正文始终完整保存在本地。

索引在本地按需提取原有 Markdown 标题；代码块中的伪标题不会当成章节。单一标题下有大段正文时，同时提供整个章节和可单独读取的小段。无标题时按段落、列表、代码块和长文本范围建立条目。条目包含 ID、标题或类型、原文短摘录及起止位置，不调用模型生成摘要，不要求接收方按固定格式写回答。索引本身较大时分批提供，使用 `index_offset` 继续读取；极端碎片化内容会明确标记索引合并，并保留剩余原文范围。

需要模型参数、会话和权限信息、续接条件、用量或耗时时，设置 `details:true`。原有详细字段均保留；可同时设 `include_result:false`，避免重复带入正文：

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

显式 `include_result:true` 可一次取得全文；指定章节可一次读取多段，并按原文顺序合并重叠范围。显式范围仍带必要的截断和后续位置标记，但不再设 60,000 字符单次上限；省略 `output_limit` 表示读取剩余部分。章节选择不能与范围或索引翻页混用。`include_result:false` 只查状态和已有输出长度，不返回正文或索引。

范围位置按 UTF-16 单元计算；请求边界落在 emoji、部分数学字符等代理对内部时，会扩展到完整字符，并返回实际 `output_offset` 和 `next_offset`。连续读取使用返回的后续位置，避免漏字或重复。

普通任务标记完成需同时满足 CLI 正常退出、收到原生轮次完成确认并取得非空回答。缺少确认时按失败保留已有文字和可恢复会话，不能把中间输出当作完整答案。

索引是导航，不是回答摘要；完整审查需要接收方主动取得完整相关内容。原文位置沿用 JavaScript 字符串索引，不是 token 计量。终态索引最多缓存 4 份，普通短回答、显式全文和状态查询不生成索引；运行中变化的内容不提供稳定章节选择。

状态为 `starting`、`running`、`completed`、`failed`、`cancelled`、`timed_out`。`completed` 表示 CLI 成功退出并返回了最终回答；回答中的事实、改动和验证声明仍需按任务核验。

### 消息归属

`get_task` 加 `details:true` 可查看 `route`。只查归属时再加 `include_result:false`。普通回传不携带这组字段。

- `conversation_id` 是首轮任务 ID。`message_id` 是本轮任务 ID，`round` 是本地轮次。已完成的回答通过 `reply.in_reply_to` 对应请求。原生会话 ID、模型和可编辑标题都不用于选择本地会话。
- `sender` 由入口决定。MCP 发起和续聊记为 `initiator`，原生控制操作记为 `system`，缺少来源的旧任务记为 `unknown`。独立交互入口直接发出的消息记为 `user`。MCP 返回的网页链接仍只读。正文或工具参数不能指定身份。普通 CLI 输入含简短的来源说明，平台仍可能把整段文本当成同一角色。
- 当前 `recipient` 为指定会话的接收端 `agent`，可见范围 `visibility` 默认为 `conversation`，私聊为 `direct`。`reply_required` 表示消息是否要求作答。控制操作和回答本身不要求继续回复。查看不触发投递。
- 在 `get_task`、`continue_task`、`control_session`、`cancel_task` 中，可随 `task_id` 传预期的 `conversation_id`。不匹配时拒绝执行。续聊和控制操作仍须指定最新可续接的任务 ID，同一父轮最多成功接出一轮。省略 `conversation_id` 时沿用原有按任务 ID 操作的方式。

这个校验用于防止选错目标。共用同一状态目录的 MCP 客户端仍可查询该目录的任务。需要限制旁观者看到的内容时，只交付[单会话只读链接](#单页查看)。

### continue_task

`prompt` 提供新指令。可选的 `context` 单独传递新增证据，原生会话负责保留已有历史。双方可按需互告查阅范围，仍可复核同一材料。

```json
{"task_id":"已完成的一轮任务 ID","prompt":"核对原文第 3 段，再重新判断你的第二条意见。"}
```

继续指定会话，返回新的任务 ID；保留平台、目录、模型及权限，累计轮数。只允许从最新且已停止的可恢复轮次继续，一个轮次只允许接出一个后续任务。取消、超时或失败后，只要保留了原生 session ID，仍可显式续接；单次会话或尚未获得 session ID 的任务不能续接。

续接只提供新的指令、证据或需讨论的意见编号。原会话已有的材料不必再次整份粘贴。

### control_session（按需原生操作）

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
| Claude Code | 恢复旧 session，直接发送原生 `/compact` | `options.focus` 可选，单行、最多 4000 字符；安全模式、禁用模型工具；须收到 manual `compact_boundary` 才确认完成 |
| Codex | 短生命周期 app-server：`thread/resume` → `thread/compact/start` | `options` 只接受空对象；只开放原任务的 `native` 模式。app-server 没有 exec 路径的忽略配置／规则旗标，`clean` 会话明确拒绝，不自动降级。须收到当前 thread 的压缩项完成与成功轮次事件 |

两种适配路径已核对官方协议与本机 CLI 格式，模拟 CLI 测试通过；Codex 的真实初始化及 stdin 关闭退出已验证。尚未运行会消耗额度的真实压缩，能力查询如实标明该验证范围。CLI 返回 success 或普通摘要而没有原生压缩完成证据时，任务不能报告压缩成功。

平台专有选项按适配器校验，不提供原始命令透传。新平台或新操作在适配器内扩展，普通协作不会启动这些控制路径，也不会常驻原生进程。

### cancel_task

```json
{"task_id":"正在运行的任务 ID"}
```

提出取消请求，再用 `get_task` 确认最终状态。后台 worker 终止 CLI 进程组，对忽略正常终止信号的进程继续强制结束。取消不会撤销此前已经写入的文件。

## 会话、历史与用量

CLI 进程每轮启动，回答完成后退出；逻辑会话历史另行处理。当前不会自动打开独立聊天窗口，也不保持模型进程在线或发送保温消息。

| `session_policy` | 原生历史 | 后续使用 |
| --- | --- | --- |
| `resumable`（默认） | 由 CLI 持久化 | 同一工作且旧历史仍适合带入时，用 `continue_task` |
| `single-use` | Codex 使用 `--ephemeral`，Claude 使用 `--no-session-persistence` 关闭原生会话持久化 | 不能续接。结果仍可按任务 ID 查询 |

单次模式关闭的是原生会话历史持久化，本服务的任务输入、结果和必要元数据仍保留；平台服务端日志和提示缓存由平台管理。CLI 不支持指定旗标时任务明确失败，不自动退回可恢复模式。

独立第二意见、无关任务或需要排除已见信息时，使用 `start_task` 创建新会话。角色、权限、材料版本变化时先判断旧历史是否适合继续。需要精选摘要时由发起方放入新任务，不自动增加模型摘要调用。

详细查询的 `history_mode` 区分新会话 `new`、原生 ID 已确认的 `resumed`、未确认的 `resume_unconfirmed` 和 ID 冲突的 `session_mismatch`。ID 冲突会停止执行并阻止沿错误分支续接。`can_continue` 和 `cannot_continue_reason` 同时反映生命周期、权限和后续轮次。单轮超时与缓存失效都不代表会话过期。原生客户端仍可能清理历史，可读记录无法自动恢复原生会话。

### 用量口径

原生 CLI 还会带入基础提示和工具上下文，短问题也可能有较高的输入量。分别核对缓存命中、模型报告的 token 与实际额度变化。

详细查询中的 `usage_reports` 只保留 CLI 实际报告的 token 字段及来源、范围和 `interim`／`final` 标记；未报告时为 `null`，未提供的计数字段省略。已报告的零保留为零。失败、取消或超时保留退出前已收到的报告，不能据缺失数据判断零消耗。

| 来源 | `scope` | `input_basis` | 如何理解 |
| --- | --- | --- | --- |
| Codex `turn.completed.usage` | `session` | `includes_cache` | 本机 CLI 将原生会话总计快照映射至该事件，不按轮次重复相加 |
| Claude `result.usage` | `turn_main_loop` | `excludes_cache` | 当前用户轮次主循环的报告；缓存读写单列 |
| Claude `result.modelUsage` | `session` | `excludes_cache` | 按模型报告的累计快照，涵盖更广的查询流程；不是新增一份可与主循环相加的消耗 |
| Claude `assistant.message.usage` | `last_reported_step` | `excludes_cache` | 最后收到的单步报告；终态报告未到达时保留为 `interim`，不代表整个任务 |

不同来源或范围的报告不能直接求和；当前不推算累计值的本轮增量，也不把 CLI 的美元估算当订阅实际扣费。口径依据本机 Codex 0.172.0、Claude Code 2.1.332 的接口与官方资料。

详细查询中的 `timing` 返回 worker 启动等待、CLI 执行时长和首个可识别事件时间，单位为毫秒。首事件通常是会话元数据，不是首个模型 token；未知值为 `null`。

模型侧缓存与本地观察文件缓存分别管理。恢复会话不保证缓存命中；保持本地进程存活也不能保证缓存有效。这里通过现有事件观测用量，不另发缓存探测请求、不维护常驻池。

历史保留与清理仍由原生 CLI 和本服务各自管理，本版不自动删除历史或结果。

## 上下文和权限

父聊天记录不会自动传入。发起方决定 `prompt`、`context` 和工作目录；服务不替模型编写任务，也不固定“谁负责规划、谁负责实现”。

平台能力集中在 [src/platforms.ts](../src/platforms.ts)，与 `guidance/<平台>.md` 的使用观察分开。能力查询不读取观察文件；准备协作时再按所选双方读取。仓库默认不提供个人观察。需要时可在本地创建对应文件，记录具体任务和适用条件。同一平台兼任双方角色时只返回一份观察，并标明两个角色。

接收方每轮只自动获得共用短执行规则、权限摘要和显式提供的 `prompt`／`context`，不再附带平台观察、发起方准备结果或父聊天。由本服务启动的 worker 也不能调用发起方参考入口。角色变化可以发生在其他发起会话，已见内容不会因此被遗忘。

观察在 MCP 进程内按需缓存，每个平台首次请求读取一次，后续请求复用；修改观察文件后重启该 MCP 服务生效。执行任务、查询状态和追问不读取观察文件，也不扫描全部文档。

新任务继承参数或显式查询本机模型时，服务按文件标识、大小和修改时间检查缓存。文件变化后按需重新读取，无需重启。进程环境变量变化仍需重启。追问和 worker 复用首轮快照。

`clean` 是默认值：

- Codex 跳过用户配置和 execpolicy 规则，按次关闭记忆读取、记忆生成和项目 AGENTS 注入；按次将工作目录标记为不受信任，防止加载项目配置。此标记不保存到用户配置。仍保留 CLI 登录，管理策略由平台决定。
- Claude 使用 `--safe-mode` 跳过记忆、CLAUDE.md、插件等定制，保留订阅认证，同时关闭外部 MCP 和斜杠技能。
- Antigravity 拒绝 MCP 工具调用。即使使用 `clean`，原生 CLI 仍可能加载全局或工作区规则和 hooks。

发起方参考资料不会因 `clean` 或 `native` 模式自动注入接收方。`native` 下仍须考虑平台自身会加载哪些上下文。

`native` 保留更多平台原生上下文。Codex 此时会按自身规则加载配置、MCP 和 hooks，它们可能在内置 sandbox 外执行；如需可靠限制文件改动，应保持 `clean`。Claude 两个模式都关闭外部 MCP 和斜杠技能，命令执行按任务单独开放。

干净上下文仍能看到允许读取的工作目录文件。需要独立第二意见时，应将选定原材料放入单独目录，避免把第一方结论或用户倾向也放在里面。这里没有实现自动文件快照或按文件精细授权。

| access | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| `read-only`（默认） | 官方 read-only sandbox，自动审批关闭 | 基础文件工具 Read、Glob、Grep，使用 restricted / dontAsk | 拒绝 `write_file(*)`，不提供文件读取白名单 |
| `workspace-write` | 官方 workspace-write sandbox，自动审批关闭 | 基础文件工具增加 Edit、Write，使用 restricted / acceptEdits | 使用 `accept-edits`，保留任务的工具限制 |

`capabilities` 按任务增加常用能力，与文件写权限分别设置：

| 能力 | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| `web_search` | 开放并预授权原生 WebSearch | 启用原生 `--search` 在线搜索 | 未接入 |
| `web_fetch` | 开放并预授权原生 WebFetch | 当前未接入，显式请求会报错 | 放行 `read_url(*)`，禁止与 `shell` 同时开启 |
| `shell` | 开放 Bash，强制原生 sandbox | 原生 exec 已有命令工具，保留原 sandbox | 开启终端 sandbox，默认拒绝命令联网，不支持 `shell_network_domains` |

例如只让 Claude 联网查资料：

```json
{ "provider": "claude", "model": "claude-sonnet-5-5", "cwd": "/path/to/project", "prompt": "核实相关官方文档并给出来源", "capabilities": ["web_search", "web_fetch"] }
```

需要编译或测试时，按任务开放 `shell`；会写构建产物的任务使用 `access: "workspace-write"`。Claude 的 Bash 禁止脱离 sandbox 重试，sandbox 不可用时拒绝运行。只读 Bash 禁止写入项目目录，保留原生临时／运行状态写入；允许编辑时沿用原生工作目录和临时目录写入规则。**shell 的原生读取范围比 restricted 文件工具更广**，不能把它当作目录读取白名单。

Claude 命令联网默认关闭；需要时通过 `shell_network_domains` 指定域名，拒绝裸通配符 `*`，可含子域通配符和端口，例如 `["registry.npmjs.org", "*.example.com:443"]`。域名限制由原生 sandbox 的严格白名单实施，不能在命令中临时扩大。WebSearch／WebFetch 单独开放，开启它们不会同时开放命令联网。非空域名列表当前只接入 Claude shell，其他组合会报错。原生管理策略仍可能施加额外限制。

`continue_task` 省略 `capabilities` 时继承上一轮，显式传入时替换；`[]` 清除额外能力。去掉 Claude shell 时，同时清除继承的命令网络域名。Codex 的原生 shell 属于基础能力，不受这个额外能力列表关闭。

发起方可按需查询 `get_collaboration_guidance({"recipient":"claude","capability":"shell"})`，只返回该能力的接入状态和限制，不启动 CLI 或读取行为观察。普通任务不增加探测进程；只有启用 Claude shell 时才配置命令 sandbox。

本机 Claude CLI 2.1.332 的工具开放、sandbox 写入限制和命令网络白名单已用本地模拟 API 驱动验证；网络测试访问公开示例站点，未调用真实模型。WebSearch／WebFetch 的真实服务调用尚未实测。显式编辑授权由发起客户端根据用户请求判断，MCP 服务不充当用户授权系统。

本服务拒绝两个写任务同时操作相同或上下级目录；不同 Git worktree 可以并行。目录规则无法发现两个不相邻目录通过硬链接等方式共享同一文件，外部编辑也不受本服务调度。只读任务可以与写任务并行，但读取过程中内容可能变化；需要稳定审查材料时使用独立副本。

子会话继承 `AI_COLLAB_CHILD` 标记。该标记存在时，MCP 拒绝所有六项工具调用，包括查询历史、准备信息和取消。这层检查只覆盖本 MCP 接口。同一系统账号下的文件访问仍取决于原生工具和系统权限。

## 查看问答记录

每轮工具调用的参数包含委派任务，完成结果包含对方回答。主 AI 使用这份结果，你在宿主界面查看同一份结果；不要为了展示再调用一次 `get_task` 取相同正文。宿主是否完整显示工具参数与结果取决于它的界面。

### 选择显示方式

新任务优先使用本次指定的 `view`，省略时依次采用接收平台的设置、全局默认值、后台运行。续聊省略 `view` 时沿用上一轮的方式。临时指定只影响这条会话，不改配置或其他会话。

用户级配置保存在 `~/.config/ai-collab-mcp/view-defaults.json`。例如，下面的设置让发给 Antigravity 的新任务使用只读网页，其他平台默认后台运行。

```json
{
  "default": false,
  "providers": {
    "antigravity": true
  }
}
```

`providers` 使用接收平台 ID（`codex`、`claude`、`antigravity`）。两个字段都可省略。布尔值 `true`、`false` 不加引号，原生模式写成 `"native"`。新版服务在新任务需要默认值时读取配置，编辑后无需重启。查询 `get_collaboration_guidance({"topic":"delivery"})` 的 `delivery.default_views` 可核对各平台的生效值，不会启动模型。

| 选择 | 新任务 | 续聊 |
| --- | --- | --- |
| 省略 | 按接收平台和全局配置选择 | 沿用上一轮，已关闭的网页不会自动重开 |
| `false` | 后台运行 | 切回后台。已经打开的只读页仍能看到同一会话的记录 |
| `true` | 本地只读页 | 复用只读页 |
| `"native"` | 使用接收方的原生界面 | 在同一原生会话中继续，窗口复用取决于适配器 |

`get_collaboration_guidance` 的 `topic: "permissions"` 可按 `recipient` 查询 `capabilities.native_view`。该字段只列出已接入的界面和系统。平台未接入或系统不支持时，显式选择原生显示会在创建任务前被拒绝。运行中显示或收取结果失败不会自动重发。事后可通过 `get_task` 选择总览或单会话只读页。

### Antigravity 的原生终端

本机 macOS 与 agy 1.6.3 已验证首轮和续聊。用已选定、已获许可的模型发起任务，增加 `"view": "native"`。MCP 打开系统「终端」旁看同一个交互式 agy 进程。续聊复用该会话的窗口，关掉后，下次原生续聊会重开。窗口只接收画面，关闭窗口不取消任务，停止执行用 `cancel_task`。每轮结束会退出 CLI，保留画面和用于续聊显示的本地连接。窗口为 94 列、32 行，长内容以原生界面可见区域为限，完整问答见本地记录或只读页。

原生模式使用 macOS 自带的 Terminal、osascript、expect 和 nc。首次运行时系统可能要求允许控制「终端」。空目录经核对后可自动确认 agy 的目录信任提示。有内容且尚未受信任的项目需要先在 agy 确认。旁看模式不批准工具授权或登录提示。以 `/`、`!` 开头的交互命令及含终端控制字符的输入会被拒绝。

此适配器通过 [agy 会话级设置](https://antigravity.google/docs/cli/reference/) 指定[状态栏命令](https://antigravity.google/docs/cli/statusline/)，不写入项目 Hooks 或全局配置。它用会话 ID、空闲状态和本轮原生记录核对问题与最终回复。续聊从发送前的记录末尾读取。工具动态直接显示在原生界面，当前不向网页补录工具明细或用量。若需要留存这些明细，启动时选只读页。

### 用户交互入口

由本人在项目目录启动。使用与 MCP 一致的状态目录、模型策略、CLI 和登录环境。首次使用前构建这一版本，所有共享该目录的进程和查看器都应更新。旧版本不识别接管标记和私聊字段。

```sh
npm run interact -- <任务ID> [其他任务ID …]
```

把占位符替换成 1–8 个已存在的任务 ID，用空格隔开。每个 ID 授权所在会话的历史和后续轮次。打开终端给出的本机链接，在标题处切换会话。核对接收端、模型、会话 ID 前缀、当前轮次及权限。本人链接包含操作凭据，切勿贴给 AI 或其他人。工具返回的 `view_url` 无法升级为本人链接。身份依据是持有该链接，不能区分同一系统账号下能直接读取状态或另启本机进程的人。

| 操作 | 递送与影响 |
| --- | --- |
| 定向补充 | 沿用原会话、模型和任务权限，点击发送后新开一轮。显示“本机启动”时仍需等待结果。页面不会中断原任务或代替平台确认接收。 |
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
| 设置新会话 | 沿用平台和工作目录。重新选择获准模型，默认只读、无附加能力。可选范围不超过原会话。干净模式仍可能读取工作目录中的文件 | 明确点“发送并新建会话”才发出首条消息，从第 1 轮开始。原会话、草稿、排队消息和材料不转入 |

新会话使用单独的输入框，以用户本人身份发送。页面不会代选默认模型，选择后才查询档位。支持的来源有本机模型缓存、CLI 帮助和平台模型列表。未选档位时由 CLI 决定，不套用桥接器保存的旧会话参数。可按平台选择单次历史，单次来源不能升级为可续接。每个本人窗口合计最多 8 条会话。新会话会留存可用工具详情，记录可在本机查看，不具备不同系统账号之间的隔离。

只读链接不能执行上述操作。模型许可在执行时重新核对。如果页面未收到确认，先核对任务和历史，避免重复发送。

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

## 状态、并发与恢复

每项任务由独立后台 worker 运行。客户端断开、关闭 MCP 连接后任务继续执行；重新连接并使用任务 ID 即可查询或取消。两个客户端使用同一个状态目录时共享任务和并发限制，不需要额外守护进程或数据库。

源码版默认状态保存在项目 `.state/`，独立运行包默认使用 `~/.local/state/ai-collab-mcp` 并把可读记录放在其中的 `conversations/`。跨版本切换见[升级与停用](portable.md#升级回退和停用)。两种安装方式都可用 `AI_COLLAB_STATE_DIR` 改到其他目录。目录和任务文件分别以 0700、0600 创建；输入材料、结果和错误保存在本机，不自动删除或上传。将两个客户端指向同一份源码即可默认共用状态目录。源码副本不同则需显式配置相同的 `AI_COLLAB_STATE_DIR`。

在共享锁内，服务按任务目录核对 `.state/.closed-v1`。索引只保存已结束的任务 ID 和创建时间，缺少索引时自动从任务文件重建。启动、续接和控制只检查未收录任务，列表按需加载最近 20 项。列表遇到损坏的记录会报告数量和最多 5 个 ID。已确认结束的记录损坏不影响调度，无法确认是否还在运行的记录会阻止新任务，避免遗漏写入冲突。

后台进程仅在进度变化时更新状态文件，常规进度写入间隔至少一秒，终态直接保存。单条事件最大 8 MiB，整轮标准输出与错误输出合计最多 64 MiB。超限会明确报错，不把不完整结果标成成功。

worker 异常退出后，下次查询会把任务标成失败，不自动重试。系统重启不会恢复未完成计算；原生 CLI 会话是否可恢复由对应平台决定。突然强杀 worker 可能留下其 CLI 子进程，此时应在系统进程列表中核对，不能将“失败”理解为所有进程均已退出。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `AI_COLLAB_STATE_DIR` | 源码版 `.state/`，独立包 `~/.local/state/ai-collab-mcp` | 所有客户端共用的本地状态目录 |
| `AI_COLLAB_CONVERSATIONS_DIR` | 源码版项目 `conversations/`，独立包或指定状态目录时为状态目录内的 `conversations/` | 供人查看的 Markdown 记录目录，与模型上下文分开 |
| `AI_COLLAB_MODEL_POLICY_FILE` | `~/.config/ai-collab-mcp/model-policy.json` | 由使用者在宿主配置中指定的绝对路径；任务参数不可覆盖，共享任务的客户端应使用同一策略 |
| `AI_COLLAB_VIEW_DEFAULTS_FILE` | `~/.config/ai-collab-mcp/view-defaults.json` | 可选的显示配置绝对路径，独立于模型开关 |
| `AI_COLLAB_INLINE_RESULT_CHARS` | `8000` | 自动回传全文的体积阈值；正安全整数，不是生成长度限制 |
| `AI_COLLAB_MAX_CONCURRENT` | `2` | 活跃任务上限，允许 1–8；共享状态的客户端应使用相同值 |
| `AI_COLLAB_CODEX_BIN` | `codex` | Codex 可执行文件路径 |
| `AI_COLLAB_CLAUDE_BIN` | `claude` | Claude 可执行文件路径 |
| `AI_COLLAB_AGY_BIN` | `agy` | Antigravity CLI 可执行文件路径 |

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
