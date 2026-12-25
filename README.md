# AI Collab MCP

通过本地 MCP 服务委派一次任务、取得第二意见或续接原生 CLI 会话。当前支持 Codex、Claude Code 和 Antigravity（`agy`）。可从任意兼容的 MCP 客户端发起，平台与分工由用户选择。

## 快速开始

需要 Node.js 22+。只安装并登录本次要调用的 CLI。真实调用沿用该 CLI 的账号和计费方式。

1. **准备运行包。** 已有可用的 `dist/server.js` 即可跳过构建。首次从源码安装时，在仓库根目录运行构建命令。

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

2. **接入客户端。** 选择 [Codex](examples/codex.toml)、[Claude Code](examples/claude-mcp.json) 或 [Antigravity](examples/antigravity-mcp.json) 的配置示例，替换本机绝对路径，只合并对应条目。宿主通过 stdio 启动 `node /绝对路径/dist/server.js`。
3. **由用户设置模型许可。** 参考[策略示例](examples/model-policy.json)手动配置 `~/.config/ai-collab-mcp/model-policy.json`。总开关和模型条目都须开启。缺失、格式错误或未列出的型号均拒绝调用。AI 无权替用户放行。
4. **检查接入。** 确认客户端能发现下表六个工具。调用 `get_collaboration_guidance`，参数 `{"topic":"targets"}`，核对已许可的模型。这一步不发起模型对话，也不证明账号可用。

`npm start` 可手动启动同一 stdio 服务，等待协议输入属于正常行为。日常由宿主启动，无需再开一份。更多配置见 [接入客户端](docs/reference.md#接入客户端) 和 [模型开关](docs/reference.md#模型开关)。

## 一次协作

用户已明确本次的平台和模型时直接沿用，缺少选择时先问。只传任务与必要材料，父聊天不会自动转发。默认 `read-only` 限制写入，不能保证接收方只读指定文件。独立评审前先检查[信息边界](docs/collaboration-workflow.md)和[实际权限](docs/reference.md#上下文和权限)。

| 目的 | 工具 | 使用要点 |
| --- | --- | --- |
| 查询可用能力 | `get_collaboration_guidance` | 按需查询模型、档位、权限或显示默认值 |
| 发起 | `start_task` | 传 `provider`、`model`、`cwd`、`prompt`。可用 `wait_until_done: true` 一次等到回答 |
| 取回 | `get_task` | 已拿到 ID 时只传 `task_id` 即可等待完成。短回答直接返回，长回答先返回索引 |
| 续聊 | `continue_task` | 显式发起下一轮，沿用原会话和模型 |
| 停止 | `cancel_task` | 关闭页面或断开连接不会取消任务 |
| 原生操作 | `control_session` | 先核对目标平台支持的操作，例如手动压缩 |

未配置显示偏好时默认后台执行。`view: true` 复用本地只读总览。只想看一条会话时，用 `get_task` 的 [`view: "conversation"`](docs/reference.md#单页查看)。可在宿主内嵌页或本机浏览器打开。页面先显示近期问答，更早的消息、请求详情、工具和[文件活动](docs/reference.md#协作对话与文件活动)按需加载。`view: "native"` 目前支持 macOS 上的 Antigravity 终端旁看。可按平台设置默认值，也可单次覆盖。查看进度无需反复向模型请求状态。本机会保存任务和回答。发给接收方的材料仍会经过所选 CLI 和对应服务。

## 用户介入

在项目目录手动运行 `npm run interact -- <任务ID>`，打开终端打印的本人专用链接。请用实际任务 ID 替换占位符。可以定向补充、明确排队、公开同步、私聊或接管后续操作。在[会话](docs/reference.md#会话与独立请求)里查看用量和权限，按平台能力压缩历史或另开对话。普通 MCP 链接仍只读。私聊沿用原生历史，详见[交互入口与可见范围](docs/reference.md#用户交互入口)。

## 按需查阅

- [工具调用与示例](docs/reference.md#发起方准备与任务管理) · [会话与用量](docs/reference.md#会话历史与用量) · [显示与记录](docs/reference.md#查看问答记录) · [状态与恢复](docs/reference.md#状态并发与恢复)
- [项目协作规则](AGENTS.md) · [开发规范与测试定位](docs/development.md) · [Git 工作流](docs/development.md#git-工作流)
- [交互客户端开发计划](docs/interactive-collaboration-plan.md) 记录各阶段进度、原生能力和验收条件。
