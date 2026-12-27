# AI Collab MCP 运行包

[English](../portable.md) | **简体中文**

需要 Node.js 22 或更高版本。解压到固定目录，保留整个文件夹。无需安装 npm 依赖。只需安装并登录本次要调用的接收方 CLI，真实调用沿用它的账号与计费方式。

## 接入

在运行包根目录按客户端选择一条命令。脚本只打印包含当前 Node 和服务绝对路径的配置片段，不读取或修改客户端配置。

| 发起客户端 | 生成配置 | 合并位置 |
| --- | --- | --- |
| Codex | `node scripts/client-config.mjs codex` | `mcp_servers.ai-collab` |
| Claude Code | `node scripts/client-config.mjs claude` | `mcpServers.ai-collab` |
| Antigravity | `node scripts/client-config.mjs antigravity` | `mcpServers.ai-collab` |
| DeepSeek Harness | `node scripts/client-config.mjs dsh` | 将 `servers.ai-collab` 合入 `mcp-manager.config.servers` |

只合并输出中的 `ai-collab` 条目，保留其他服务。兼容 stdio 的其他客户端可直接用 Node 启动包内的 `dist/server.js`，以单个参数传递完整路径。插件宿主需要支持 `mcp.json` 中的 `${PLUGIN_ROOT}`。桌面客户端找不到接收方命令时，在该条目的环境中按需指定 `AI_COLLAB_CODEX_BIN`、`AI_COLLAB_CLAUDE_BIN`、`AI_COLLAB_AGY_BIN` 或 `AI_COLLAB_DSH_BIN` 的绝对路径。

Antigravity 插件加载器根据 Agent Plugins 兼容模式选择 `mcp.json` 或 `mcp_config.json`，两者指向同一服务。已手动配置服务的用户不必重复注册。支持 `global` 的 Antigravity App 可从左栏 **Plugins → 协作回看** 手动查看公开记录，CLI 不显示页面。

重新加载 MCP 服务。对话中使用的七个工具包括查询与任务管理（`get_collaboration_guidance`、`start_task`、`get_task`、`continue_task`、`cancel_task`）、原生会话操作（`control_session`）和挂载卡片（`show_collaboration`）。客户端可能额外显示用于卡片、回看或打开文件的内部工具，模型无需调用它们。

**界面语言。** 不设置 `AI_COLLAB_LOCALE` 或设为 `auto` 时优先跟随客户端，其次跟随系统。卡片和回看页打开时也能接收语言。如果客户端到这时才提供，侧栏入口和页面的语言可能不同。系统语言不受支持时使用简体中文。需要固定语言时，运行 `node scripts/client-config.mjs codex en`，将 `codex` 换成客户端名，语言可选 `en` 或 `zh-CN`，也可在服务环境变量里指定。重载 MCP 后重新打开页面。历史消息和工具输出保留原文。

## 登录与自定义网关

服务沿用原生登录目录、系统代理和证书设置，按平台筛选传给 CLI 的环境变量。自定义网关需要额外变量时，在 MCP 宿主的服务环境中设置 `AI_COLLAB_CODEX_ENV_PASS`、`AI_COLLAB_CLAUDE_ENV_PASS`、`AI_COLLAB_AGY_ENV_PASS` 或 `AI_COLLAB_DSH_ENV_PASS`。填写逗号分隔的变量名，例如 `MY_GATEWAY_KEY,MY_GATEWAY_URL`。变量值由宿主原有环境提供。请勿把密钥填入名单或任务文本。重新加载服务后生效。

若选用 DSH 作为接收方，模型 ID 为 `deepseek-official/deepseek-flash`，支持只读、可续聊的任务。请保留 `dist/dsh-readonly.yml`，在 DSH 的 Models 页面保存凭据，或在 MCP 服务环境中设置 `DEEPSEEK_API_KEY`。

## 模型许可与验证

首次安装时，由用户参考 `examples/model-policy.json` 创建 `~/.config/ai-collab-mcp/model-policy.json`。开启总开关 `enabled`，仅放行自己选择的模型。已有策略无需覆盖。示例 ID 不代表本机可用。策略缺失时，服务拒绝启动任务。

调用 `get_collaboration_guidance` 并传入 `{"topic":"targets"}`，核对接入和许可名单。此操作不调用模型，也不验证远端登录。客户端和脚本不会代改许可。

## 记录和权限

- 各版本运行包默认共用当前用户的 `~/.local/state/ai-collab-mcp`。原始记录以任务目录为单位，可读副本在其 `conversations` 子目录。目录可能含提问、文件路径和工具输出。备份时复制完整状态目录，请勿随程序分发。
- 自定义状态和可读副本目录可分别设置 `AI_COLLAB_STATE_DIR`、`AI_COLLAB_CONVERSATIONS_DIR`。从源码版切换且要保留历史时，明确指向原来的 `.state` 和 `conversations`。所有客户端、本人入口和导出命令应使用一致的绝对路径。运行包不附带个人观察，可按需在包内的 `guidance/` 下加入本人维护的平台文件。
- `clean` 按平台减少自定义配置，agy 仍可能加载规则和 hooks。错误和工具详情中会遮盖部分常见凭据，正常问答与材料会保留原文。反馈问题前请检查日志和截图。
- 新协作默认开放已接入的网页工具，`web:false` 只关闭本轮，续聊自动恢复会话设置。agy 仅控制网页读取，无法保证禁用独立搜索。
- 未设置显示偏好时默认后台运行。支持 MCP Apps 的客户端可将 `view-defaults.json` 的全局或平台默认值设为 `"inline"`。单次传入 `view` 优先，`view:true` 使用本机只读页。本人在运行包根目录运行 `node dist/viewer.js --interact <任务ID>` 可打开单独的操作入口，链接只供本人使用。只读权限限制写入，不能保证只读取指定文件。私聊在原生会话里保留历史。关闭页面不会取消已发送的任务。
- 新建可续聊的 Codex 任务使用 `context_mode:"native"` 时，App Server 会尝试将新线程放入桌面侧栏的「协作」分组。分组失败不影响问答，原有 `exec` 会话仍沿用原路径。可用 `initiator_model` 标明已知的发起模型。原生模式可能加载额外工具与规则，默认的 `clean` 仍使用 `exec`。
- 实时卡片默认允许在符合条件的轮次插话。在 `show_collaboration` 中传 `allow_input: false` 可将卡片设为只读。[侧栏协作回看](reference.md#侧栏协作回看)支持归档、恢复和管理 MCP 回收站，不能发消息。
- 在回看中用「项目」整理已加载的会话，点 **···** 复制 ID 或路径。Antigravity 支持 `aux_pane` 时，可在右侧「协作面板」选择会话后点「接入实时」。插话只发给所选接收方。
- 可输入卡片和本人消息编辑器发送前可在 5 秒内撤销或立即发送。公开 Codex App Server 轮次显示「本轮插话」时，提交会沿用当前轮次和权限，可能增加推理用量。投递未确认时请查原生记录，不自动重试。
- 在支持全局入口的 Codex 桌面端，可在侧栏应用中查找「协作回看」。它与 Antigravity App 的回看共用同一套历史管理规则。状态目录、可读副本目录和历史空间一致时，两个方向的公开协作都可查看。列表手动刷新，旧记录可输入完整任务 ID 打开。原生「协作」线程分组只显示符合条件的 Codex 线程。
- 卡片在收到回答片段时就地排版 Markdown 和完整公式。卡片和回看页中的文件引用可展开查看和复制位置，默认不启动编辑器。升级后重开页面即可查看旧回答中的公式，无需重发。代码片段和无法解析的公式保留原文。
- 首次协作前可在「协作回看 → 设置 → 模型权限」选择已放行的平台和模型，保存新协作的网页工具、Shell 偏好和以后在卡片修改权限时预选的范围。现有权限和审批检查保持不变。
- 点卡片右上角或回看侧栏的齿轮，打开「外观与阅读」设置。配色和正文字号默认跟随客户端，缺失时分别使用明暗灰阶和 14 px。动效默认跟随系统。可开启「默认展开提问」，私聊内容始终隐藏。客户端允许本地存储时会记住选择。
- 卡片显示「已暂停同步」时点「恢复」。重启服务后，用已有任务 ID 调用 `show_collaboration` 重新挂载，无需重新发起任务。
- 支持实时审批的新会话默认启用[手动审查](reference.md#原生审批方式)。用 `view: "inline"` 打开卡片处理申请。已有会话保留原模式，原生自动审查需经确认开启。
- 在内嵌卡片里请接收方作答前，可展开「下轮权限」查看或[调整权限](reference.md#调整权限与实时审批)。扩大权限时在实时卡片里确认。客户端无法隔离卡片数据时，macOS 用户可在 MCP 服务环境中设置 `AI_COLLAB_APPROVAL=system`，改用系统弹窗。关闭卡片不会撤回排队消息，重启 MCP 会丢失尚未投递的队列。卡片已保存的静默补充在下轮公开请求发出前仍能撤回。

## 可选限制与会话清理

- 升级所有共用许可的进程后，用户可在版本 1 模型策略中添加 `"limits":{"providers":{"antigravity":{"workspace_write":false,"shell":false}}}`，允许原先放行的型号继续只读讨论。还可在 `limits.global` 或 `limits.models.<平台>.<型号>` 设置限制。任意一层设为 `false` 即拒绝，不能用 `true` 覆盖。禁用 `shell` 时无法调用内置命令执行的 Codex。`web_tools` 只控制接入的网页工具，`native_context` 控制原生上下文。
- 默认共用本地历史。宿主可设置 `AI_COLLAB_HISTORY_SCOPE=lab-a` 并重载服务，将状态和可读副本分开。原目录不迁移，移除该变量可恢复原视图。不同空间分别限制并发，不隔离系统账号或原生历史。
- 在相同目录和空间设置下，运行 `node scripts/history.mjs <首轮任务ID>` 预览。确认目录和轮数后，追加 `--archive <confirmation>` 移入本机归档，或备份后追加 `--delete <confirmation>` 永久删除。整条会话包括私聊轮次。清理前结束任务、撤回排队和待同步消息、释放接管。清理不删除原生历史、其他副本或请求去重索引。

## 升级、回退和停用

1. 先停止发起新任务，撤回排队消息，交还已接管的会话。等待活动任务结束或明确调用 `cancel_task`。停止本人入口，断开所有共用状态目录的旧 MCP 服务，关闭查看页。最后一个连接断开约 90 秒后查看进程退出。
2. 备份完整状态和自定义记录目录。新版本解压到另一个目录，保留旧版。重新生成配置并替换服务条目中的程序路径，保留原有环境变量。逐个重新加载客户端，检查工具和许可，再用 `get_task` 取一条历史任务。不要同时运行新旧版本。
3. 回退时停止新版，保留新版数据快照。若旧版不识别新记录格式，将升级前的备份恢复到单独目录，让旧版指向它，避免覆盖新版记录。原生平台上的会话变更无法通过本机备份撤销。
4. 仅暂停模型调用时由用户将外部策略的 `enabled` 改为 `false`。在途任务也会停止，历史查询仍可用。彻底停用时完成第 1 步，然后移除各客户端的 `ai-collab` 条目并重新加载。程序文件、外部策略和历史可分别保留。源码版若把数据放在项目内，先备份再移动程序。

## 许可证

Copyright 2026 Luxuan Sun

本项目采用 Apache License 2.0，全文和版权声明分别见运行包根目录的 `LICENSE` 和 `NOTICE`。第三方组件的许可见 `dist/THIRD_PARTY_NOTICES.txt`。
