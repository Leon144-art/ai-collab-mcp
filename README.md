# AI Collab MCP

通过本地 MCP 服务委派一次任务、取得第二意见或续接原生 CLI 会话。当前支持 Codex、Claude Code 和 Antigravity（`agy`）。可从任意兼容的 MCP 客户端发起，平台与分工由用户选择。

## 快速开始

需要 Node.js 22+。只安装并登录本次要调用的 CLI。真实调用沿用该 CLI 的账号和计费方式。

已拿到独立运行包时，按[运行包说明](docs/portable.md)接入、升级或停用，无需安装 npm 依赖。从源码使用时按以下步骤操作。

1. **准备运行包。** 首次安装或更新源码后，在仓库根目录构建。

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

2. **接入客户端。** 运行 `node scripts/client-config.mjs codex`，也可将最后一个参数换成 `claude` 或 `antigravity`。命令按当前安装目录打印配置，只合并 `ai-collab` 条目。其他宿主可通过 stdio 启动 `node /绝对路径/dist/server.js`。
3. **由用户设置模型许可。** 参考[策略示例](examples/model-policy.json)手动配置 `~/.config/ai-collab-mcp/model-policy.json`。总开关和模型条目都须开启。缺失、格式错误或未列出的型号均拒绝调用。AI 无权替用户放行。
4. **检查接入。** 确认客户端能发现下表七个工具。调用 `get_collaboration_guidance`，参数 `{"topic":"targets"}`，核对已许可的模型。这一步不发起模型对话，也不证明账号可用。

分发时运行 `npm run portable -- ../ai-collab-runtime`，目标必须是尚不存在的目录。该命令生成独立运行包，不会替换源码目录的 `dist/`。源码版和独立包的默认记录位置不同，切换前请参阅[升级说明](docs/portable.md#升级回退和停用)。

`npm start` 可手动启动同一 stdio 服务，等待协议输入属于正常行为。日常由宿主启动，无需再开一份。更多配置见 [接入客户端](docs/reference.md#接入客户端) 和 [模型开关](docs/reference.md#模型开关)。

默认保留原生登录目录、代理和证书设置，按接收平台传递认证变量。自定义网关如需额外变量，请参阅[CLI 环境与诊断](docs/reference.md#cli-环境与诊断)。请勿在提问或材料中粘贴凭据，正常问答会保留原文。

可选设置包括[用户权限上限](docs/reference.md#用户权限上限)和[独立历史空间](docs/reference.md#历史空间与单会话清理)。默认沿用原策略和共享目录。清理会话请先在本机运行 `npm run history -- <会话ID>` 预览。归档和永久删除都需要单独确认。

## 一次协作

在 Codex 侧栏保留协作记录时，先确认允许使用原生上下文，再用 `context_mode:"native"` 新建可续聊的 Codex 任务。[App Server](docs/reference.md#codex-原生协作) 会自动归入「协作」分组。运行中可通过有输入权限的卡片插话。默认的 `clean` 和已有会话沿用原路径。

支持独立 MCP Apps 入口的 Antigravity App 可从 [Plugins → 协作回看](docs/antigravity-replay.md) 查看公开记录。

用户已明确本次的平台和模型时直接沿用，缺少选择时先问。只传任务与必要材料，父聊天不会自动转发。默认 `read-only` 限制写入，不能保证接收方只读指定文件。独立评审前先检查[信息边界](docs/collaboration-workflow.md)和[实际权限](docs/reference.md#上下文和权限)。

| 目的 | 工具 | 使用要点 |
| --- | --- | --- |
| 查询可用能力 | `get_collaboration_guidance` | 按需查询模型、档位、权限或显示默认值 |
| 发起 | `start_task` | 传 `provider`、`model`、`cwd`、`prompt`。可用 `wait_until_done: true` 一次等到回答 |
| 取回 | `get_task` | 已拿到 ID 时只传 `task_id` 即可等待完成。短回答直接返回，长回答先返回索引 |
| 续聊 | `continue_task` | 显式发起下一轮，沿用原会话和模型，可用 `effort` 调整后续思考强度 |
| 对话内嵌 | `show_collaboration` | 在支持 MCP Apps 的客户端中，传已有任务 ID 挂载卡片。需要插话时加 `allow_input:true` |
| 停止 | `cancel_task` | 关闭页面或断开连接不会取消任务 |
| 原生操作 | `control_session` | 先核对目标平台支持的操作，例如手动压缩 |

新协作默认开放接收平台已接入的网页工具，不要求每轮使用。`web:false` 和 `web:true` 只影响本轮，下一轮自动恢复会话设置。持续限制用 `capabilities` 指定工具列表。agy 的开关控制网页读取，独立搜索没有经验证的禁用开关。命令权限单独设置。

在 [Antigravity 中请 Codex 协作](docs/reference.md#从-antigravity-发起-codex-协作)时，可以这样说（把括号中的内容换成已许可的型号）：

> 请用 Codex 的〈模型名〉只读评审当前项目的改动，在对话里显示协作卡片。完成后汇总发现的问题和修改建议。

用户未指定显示方式时省略 `view`，采用[显示默认值](docs/reference.md#选择显示方式)。[内嵌卡片](docs/reference.md#内嵌协作卡片)可查看按 Markdown 排版的回答，向上翻阅历史，按轮展开请求、工具、文件活动、用量和运行信息。

未配置显示偏好时默认后台执行。`view: true` 复用本地只读总览。只想看一条会话时，用 `get_task` 的 [`view: "conversation"`](docs/reference.md#单页查看)。可在宿主内嵌页或本机浏览器打开。页面先显示近期问答，更早的消息、请求详情、工具和[文件活动](docs/reference.md#协作对话与文件活动)按需加载。`view: "native"` 目前支持 macOS 上的 Antigravity 终端旁看。可按平台设置默认值，也可单次覆盖。查看进度无需反复向模型请求状态。本机会保存任务和回答。发给接收方的材料仍会经过所选 CLI 和对应服务。

## 用户介入

在项目目录手动运行 `npm run interact -- <任务ID>`，打开终端打印的本人专用链接。请用实际任务 ID 替换占位符。可以定向补充、明确排队、公开同步、私聊或接管后续操作。在[会话](docs/reference.md#会话与独立请求)里查看用量和权限，按平台能力压缩历史或另开对话。普通 MCP 链接仍只读。私聊沿用原生历史，详见[交互入口与可见范围](docs/reference.md#用户交互入口)。

## 按需查阅

- [报告问题或建议](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) · [私下报告安全问题](SECURITY.md) · [参与开发](CONTRIBUTING.md) · [更新记录](CHANGELOG.md)
- [工具调用与示例](docs/reference.md#发起方准备与任务管理) · [会话与用量](docs/reference.md#会话历史与用量) · [显示与记录](docs/reference.md#查看问答记录) · [状态与恢复](docs/reference.md#状态并发与恢复)
- [项目协作规则](AGENTS.md) · [开发规范与测试定位](docs/development.md) · [Git 工作流](docs/development.md#git-工作流)
- [交互客户端开发计划](docs/interactive-collaboration-plan.md) 记录各阶段进度、原生能力和验收条件。

## 许可证

Copyright 2026 Luxuan Sun

本项目采用 [Apache License 2.0](LICENSE)，版权声明见 [NOTICE](NOTICE)。运行包所含第三方组件的许可见 `dist/THIRD_PARTY_NOTICES.txt`。
