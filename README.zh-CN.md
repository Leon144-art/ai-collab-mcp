# AI Collab MCP

[English](README.md) | **简体中文**

AI Collab MCP 通过本地模型上下文协议（MCP）服务连接 [Codex](docs/zh-CN/reference.md#codex)、[Claude Code](docs/zh-CN/reference.md#claude-code)、[Antigravity（`agy`）](docs/zh-CN/reference.md#antigravity)、[DeepSeek Harness（`dsh`）](docs/zh-CN/reference.md#deepseek-harness)。

你可以从任意兼容的 MCP 客户端委派任务、征求第二意见或续接原生 CLI 会话。接收平台、模型、分工和权限由你选择。服务转发任务和选定的材料，续接的会话还可以利用自己的历史记录。

**Beta · 0.4.1 开发中** · [更新记录](CHANGELOG.zh-CN.md) · [升级注意事项](CHANGELOG.zh-CN.md#升级注意事项)

<p align="center">
  <img src="docs/assets/inline-review.zh-CN.gif" width="690" alt="模拟代码审查中，Gemini 找到了优惠券门槛判断的问题。展开「工具」即可看到 coupons.ts 中的比较条件。">
  <br>
  <em>审查示例 · 展开<a href="docs/zh-CN/reference.md#内嵌协作卡片">内嵌卡片</a>里的「工具」，对照原代码核实修改建议。</em>
</p>

## 主要功能

- **沿用 CLI 账号。** 在[发起客户端](docs/zh-CN/reference.md#接入客户端)注册服务，按任务指定[接收平台](docs/zh-CN/reference.md#接收平台)。接收端沿用本机 CLI 的登录状态和计费方式。
- **续接会话。** 用 `continue_task` 追问，在支持的平台上可调整思考强度 `effort`。确认后还可[接入已有会话](docs/zh-CN/reference.md#指定已有会话)。
- **查看协作。** 在聊天卡片中跟踪进度和工具调用，在 Codex 或 Antigravity 中打开「协作回看」，或使用本地只读网页。macOS 上还可在「终端」中查看 Antigravity 的运行过程。
- **设置权限和介入。** 工作区访问权限默认只读，可用 `model-policy.json` 限制模型和工具。消息发出前有 5 秒可撤销。公开的 Codex App Server 轮次支持本轮插话，也可用 `npm run interact` 接管会话。

## 快速开始

需要 Node.js 22+。只安装并登录本次要调用的 CLI。真实调用沿用该 CLI 的账号和计费方式。

已拿到独立运行包时，按[运行包说明](docs/zh-CN/portable.md)接入、升级或停用，无需安装 npm 依赖。从源码使用时按以下步骤操作。

1. **准备运行包。** 首次安装或更新源码后，在仓库根目录构建。

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

2. **接入发起客户端。** 从[配置表](docs/zh-CN/reference.md#接入客户端)选择对应命令，例如 `node scripts/client-config.mjs codex`。仅合并输出中的 `ai-collab` 条目。其他兼容的宿主可通过 stdio 启动 `node /绝对路径/dist/server.js`。
3. **由用户设置模型许可。** 参考[策略示例](examples/model-policy.json)手动配置 `~/.config/ai-collab-mcp/model-policy.json`。总开关 `enabled` 和目标模型条目都须设为 `true`。策略文件缺失、格式错误或型号未列出时，服务会拒绝调用。AI 无权修改或绕过该文件。
4. **检查接入。** 确认客户端能发现下表七个工具。调用 `get_collaboration_guidance`，参数 `{"topic":"targets"}`，核对已许可的模型。这一步不发起模型对话，也不证明账号可用。

分发时运行 `npm run portable -- ../ai-collab-runtime`，目标必须是尚不存在的目录。该命令生成独立运行包，不会替换源码目录的 `dist/`。源码版和独立包的默认记录位置不同，切换前请参阅[升级说明](docs/zh-CN/portable.md#升级回退和停用)。

`npm start` 可手动启动同一 stdio 服务，等待协议输入属于正常行为。日常由宿主启动，无需再开一份。更多配置见 [接入客户端](docs/zh-CN/reference.md#接入客户端) 和 [模型开关](docs/zh-CN/reference.md#模型开关)。

默认保留原生登录目录、代理和证书设置，按接收平台传递认证变量。自定义网关如需额外变量，请参阅[CLI 环境与诊断](docs/zh-CN/reference.md#cli-环境与诊断)。请勿在提问或材料中粘贴凭据，正常问答会保留原文。

可选设置包括[用户权限上限](docs/zh-CN/reference.md#用户权限上限)和[独立历史空间](docs/zh-CN/reference.md#历史空间与单会话清理)。默认沿用原策略和共享目录。清理会话请先在本机运行 `npm run history -- <会话ID>` 预览。归档和永久删除都需要单独确认。

**界面语言。** 插件默认跟随客户端的界面语言，客户端未提供时跟随系统。需要固定语言时，在现有 MCP 服务的环境变量里设置 `AI_COLLAB_LOCALE=zh-CN` 或 `AI_COLLAB_LOCALE=en`，重载服务后重新打开页面。详见[界面语言](docs/zh-CN/reference.md#界面语言)。

## 一次协作

用户已明确本次的平台和模型时直接沿用，缺少选择时先问。只传任务与必要材料，父聊天不会自动转发。默认 `read-only` 限制写入，不能保证接收方只读指定文件。独立评审前先检查[信息边界](docs/zh-CN/collaboration-workflow.md)和[实际权限](docs/zh-CN/reference.md#上下文和权限)。

| 目的 | 工具 | 使用要点 |
| --- | --- | --- |
| 查询可用能力 | [`get_collaboration_guidance`](docs/zh-CN/reference.md#get_collaboration_guidance) | 按需查询模型、档位、权限或显示默认值 |
| 发起 | [`start_task`](docs/zh-CN/reference.md#start_task) | 传 `provider`、`model`、`cwd`、`prompt`。可用 `wait_until_done: true` 一次等到回答 |
| 取回 | [`get_task`](docs/zh-CN/reference.md#get_task) | 已拿到 ID 时只传 `task_id` 即可等待完成。短回答直接返回，长回答先返回索引 |
| 续聊 | [`continue_task`](docs/zh-CN/reference.md#continue_task) | 显式发起下一轮，沿用原会话和模型，可用 `effort` 调整本轮及后续轮次的思考强度 |
| 停止 | [`cancel_task`](docs/zh-CN/reference.md#cancel_task) | 关闭页面或断开连接不会取消任务 |
| 原生操作 | [`control_session`](docs/zh-CN/reference.md#control_session) | 先核对目标平台支持的操作，例如手动压缩 |
| 对话内嵌 | [`show_collaboration`](docs/zh-CN/reference.md#show_collaboration) | 在支持 MCP Apps 的客户端中，用 `task_id` 挂载实时卡片。传 `allow_input: false` 可将这张卡片设为只读 |

只想查有没有协作在跑时，给 [`get_task`](docs/zh-CN/reference.md#get_task) 传 `{"status":"active","count_only":true}`。找某条记录时可按标题或模型筛选，用 `fields:["task_id"]` 只取 ID。

**支持实时审批的新会话默认启用手动审查**（`review`）。Antigravity 使用 ACP，Claude Code 使用交互式工具审批，Codex 在 App Server 通道上启用审查。在可信客户端用 `view: "inline"` 打开实时卡片即可处理申请。90 秒内未确认的卡片申请自动失效。已有会话沿用原审批方式和通道。

在实时卡片里调整「下轮权限」会自动保存。无论你还是发起方 AI 续聊，都优先采用卡片设置。下一轮开始前可以点「撤销」。原生自动审查（`auto`）需要确认后才会启用。Antigravity ACP 可同时启用 Auto、Shell 和网页读取。Codex App Server 和启用 Shell 的 Antigravity 均可从只读沙箱开始，Auto 仍可能批准额外写入和联网。详见[原生审批方式与平台默认值](docs/zh-CN/reference.md#原生审批方式)。

首次协作前就能打开 **协作回看 → ⚙ 设置 → 模型权限**。选择平台和模型，设置新协作默认使用的网页工具和 Shell，以及卡片调整权限时预选的生效范围，点「保存」。可交互实时卡片的齿轮直接打开当前模型的设置。详见[工具默认值与限制](docs/zh-CN/reference.md#上下文和权限)。

在 [Antigravity 中请 Codex 协作](docs/zh-CN/reference.md#从-antigravity-发起-codex-协作)时，可以这样说（把括号中的内容换成已许可的型号）：

> 请用 Codex 的〈模型名〉只读评审当前项目的改动，在对话里显示协作卡片。完成后汇总发现的问题和修改建议。

## 查看协作

省略 `view` 时沿用[显示默认值](docs/zh-CN/reference.md#选择显示方式)。没有设置偏好时，任务在后台运行。主模型可用 `get_task` 一次等待并获取回答。

| 需要 | 入口 |
| --- | --- |
| 在当前聊天里看进度、工具结果和历史 | 在支持 MCP Apps 的客户端选择 `view:"inline"`，再用任务 ID 调用 [`show_collaboration`](docs/zh-CN/reference.md#内嵌协作卡片)。点卡片右上角或回看侧栏的齿轮，可调配色、提问展开方式、正文字号、长回复折叠和动效。 |
| 在 Codex 或 Antigravity 查看不同平台发起的协作 | 在 Codex 侧栏的 **More** 或 Antigravity 的 **Plugins** 中打开[协作回看](docs/zh-CN/reference.md#侧栏协作回看)。选择最近会话或输入完整 ID，手动刷新。 |
| 在 Antigravity 聊天旁跟进一段协作 | 客户端支持右侧入口时，打开[协作面板](docs/zh-CN/antigravity-replay.md)，选中公开会话后点「接入实时」。 |
| 在 Codex 桌面侧栏保留原生线程 | 用户允许使用原生上下文时，新建可续聊的 Codex 任务并设置 `context_mode:"native"`。[App Server](docs/zh-CN/reference.md#codex-原生协作) 会给新线程命名并尝试归入「协作」分组，可同时使用内嵌卡片。 |
| 在本机打开只读页 | `view:true` 复用总览。只看一条会话时，给 `get_task` 传 [`view:"conversation"`](docs/zh-CN/reference.md#单页查看)。 |
| 在终端旁看 Antigravity | macOS 上的 Antigravity 任务支持 `view:"native"`。这个选项只控制显示方式。 |

卡片收到回答片段后就会排版 Markdown 和完整的 LaTeX 公式。卡片和回看页会把[文件引用](docs/zh-CN/reference.md#文件引用)缩成 `Icon.cpp:324` 这样的短标签，点击可查看或复制位置。旧记录可直接重开。

本机保存任务和回答。发给接收方的材料仍会经过所选 CLI 和对应服务。

在[协作回看](docs/zh-CN/reference.md#侧栏协作回看)中，「项目」按工作目录归组，也可以把会话拖入自建项目。点会话旁的 **···** 可改名、收藏、复制 ID 或路径，也能归档或移到 MCP 回收站。归档和移入回收站都能恢复。永久删除才会释放空间，原生会话不受影响。[查看移入回收站和恢复会话的演示](docs/zh-CN/reference.md#整理本地历史)。

## 用户介入

**停止本轮。** 在可操作的实时卡片右上角点「停止本轮」，已完成的操作不会回滚。发给「双方」并指定接收方回答时，发起方客户端只会保存上下文供后续对话使用，不会唤醒发起方来监督或叫停本轮。

**保持同步。** 拖动右上角开关到锁定位置，或点倒计时，即可保持同步。滑回左侧后，卡片在空闲 35 秒后暂停。点圆箭头可刷新或恢复同步。识别出的侧栏默认保持同步。详见[卡片行为](docs/zh-CN/reference.md#内嵌协作卡片)。

**在卡片里插话。** 实时卡片默认允许在符合条件的轮次插话，侧栏「协作回看」不提供输入框。你可以分别选择「发给」和「回答」。发送前有 5 秒可以按 Esc 撤销，也可点「立即发送」。公开的 Codex App Server 轮次显示「本轮插话」时，可直接纠正正在生成的回答。若显示「排队插话」，本轮成功结束且复核通过后才会启动下一轮。详见[卡片插话与撤销](docs/zh-CN/reference.md#卡片插话与撤销)。

**私聊或接管**　在项目目录手动运行 `npm run interact -- <任务ID>`，将占位符换成实际任务 ID。打开终端打印的本人专用链接，可定向补充、公开同步、私聊、接管或[管理会话](docs/zh-CN/reference.md#会话与独立请求)。普通只读链接没有操作权限。私聊在卡片和回看中隐藏，原生会话仍保留内容。详见[交互入口与可见范围](docs/zh-CN/reference.md#用户交互入口)。

## 按需查阅

[接入客户端](docs/zh-CN/reference.md#接入客户端) · [接收平台](docs/zh-CN/reference.md#接收平台) · [对话工具](docs/zh-CN/reference.md#对话工具) · [会话与用量](docs/zh-CN/reference.md#会话历史与用量) · [显示与记录](docs/zh-CN/reference.md#查看问答记录) · [状态与恢复](docs/zh-CN/reference.md#状态并发与恢复)

- [报告问题或建议](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) · [私下报告安全问题](SECURITY.zh-CN.md) · [参与开发](CONTRIBUTING.zh-CN.md) · [更新记录](CHANGELOG.zh-CN.md)
- [项目协作规则](AGENTS.zh-CN.md) · [开发规范与测试定位](docs/zh-CN/development.md) · [Git 工作流](docs/zh-CN/development.md#git-工作流)
- [交互客户端开发计划](docs/zh-CN/interactive-collaboration-plan.md) 记录各阶段进度、原生能力和验收条件。

## 许可证

Copyright 2026 Luxuan Sun

本项目采用 [Apache License 2.0](LICENSE)，版权声明见 [NOTICE](NOTICE)。运行包所含第三方组件的许可见 `dist/THIRD_PARTY_NOTICES.txt`。
