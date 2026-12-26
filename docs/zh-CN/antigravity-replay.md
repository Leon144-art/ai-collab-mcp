# Antigravity 左栏的协作回看

[English](../antigravity-replay.md) | **简体中文**

在支持独立入口的 Antigravity App 左侧栏选择 **Plugins → 协作回看**，打开只读全页。选择会话或输入完整的会话 ID 或任务 ID。可查看由 Codex、Antigravity 等不同客户端发起的公开协作。跨客户端的记录范围、刷新和私聊规则见[侧栏协作回看](reference.md#侧栏协作回看)。

聊天中的卡片和回看页共用[回答排版与显示设置](reference.md#挂载与显示)。重载新版服务后，重新打开回看页即可查看历史回答中的公式。

若以插件方式安装，项目根目录和独立运行包同时提供标准 `mcp.json` 与原生 `mcp_config.json`，由加载器选择其一。已配置独立服务时不要重复安装。可在插件目录用 `agy plugin validate .` 核对服务声明。该检查无法确认桌面菜单是否已加载。

[界面语言](reference.md#界面语言)默认跟随客户端。如果客户端到页面打开时才提供语言，侧栏入口可能仍跟随系统。需要统一为英文时，在现有服务中设置 `AI_COLLAB_LOCALE=en`，重载后重新打开 **Plugins → Collaboration history**。历史记录保留在原处。

## 入口声明

[Antigravity 的 MCP Apps 文档](https://antigravity.google/docs/mcp-apps.md)规定左栏全页使用 `global`，打开时工具参数为 `{}`。Antigravity 接入需要同时声明 `io.modelcontextprotocol/ui` 和 `com.google.antigravity/ui` 的 `global` 能力。仅有标准卡片能力时不会注册这个入口。聊天里的 `show_collaboration` 仍然可用。

两个客户端使用不同的入口声明，服务端共用[只读回看与分页逻辑](development.md#侧栏回看与公式排版)。
