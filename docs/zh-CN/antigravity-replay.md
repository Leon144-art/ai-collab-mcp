# Antigravity 协作回看与右侧面板

[English](../antigravity-replay.md) | **简体中文**

在支持独立入口的 Antigravity App 左侧栏选择 **Plugins → 协作回看**，打开完整页面。选择会话或输入完整的会话 ID 或任务 ID。可查看由 Codex、Antigravity 等不同客户端发起的公开协作。归档、回收站恢复、刷新和私聊规则见[侧栏协作回看](reference.md#侧栏协作回看)。

聊天中的卡片和回看页共用[回答排版与显示设置](reference.md#挂载与显示)。重载新版服务后，重新打开回看页即可查看历史回答中的公式。

在回看页或右侧面板的目录点齿轮 →「[模型权限](reference.md#上下文和权限)」，即可在发起协作前选择平台和模型并设置默认权限。

## 在聊天旁跟进协作

客户端声明 `aux_pane` 时，在右侧面板菜单中查找「协作面板」。选择公开会话，点「接入实时」。只浏览时不订阅。接入后沿用实时卡片的同步、停止、审批与插话规则。独立标签页无法可靠定位原发起聊天，因此插话只发给所选会话的接收方。

接入实时后，右侧面板默认开启「显示设置 → 保持同步」。关闭后按[普通卡片的空闲规则](reference.md#内嵌协作卡片)暂停。重新接入时恢复默认。

点「返回目录」断开实时显示并清空未发送的输入，任务继续运行。若插话正在排队，请先撤回或等候投递。左侧「协作回看」与聊天内嵌卡片仍可独立使用。

## 安装和语言

若以插件方式安装，项目根目录和独立运行包同时提供标准 `mcp.json` 与原生 `mcp_config.json`，由加载器选择其一。已配置独立服务时不要重复安装。可在插件目录用 `agy plugin validate .` 核对服务声明。该检查无法确认桌面菜单是否已加载。

[界面语言](reference.md#界面语言)默认跟随客户端。如果客户端到页面打开时才提供语言，侧栏入口可能仍跟随系统。需要统一为英文时，在现有服务中设置 `AI_COLLAB_LOCALE=en`，重载后重新打开 **Plugins → Collaboration history**。历史记录保留在原处。

## 入口声明

[Antigravity 的 MCP Apps 文档](https://antigravity.google/docs/mcp-apps/)规定左栏全页使用 `global`，打开时工具参数为 `{}`。Antigravity 接入需要同时声明 `io.modelcontextprotocol/ui` 和 `com.google.antigravity/ui` 的 `global` 能力。仅有标准卡片能力时不会注册这个入口。聊天里的 `show_collaboration` 仍然可用。

上述两个扩展也可单独声明 `aux_pane`，与 `global` 分别检测。仅应用可见的独立入口 `pane_collaboration` 接收 `{}`。内嵌工具未添加右侧入口，菜单位置与标签页行为由客户端决定。

两个客户端使用不同的入口声明，服务端共用[历史管理与分页逻辑](development.md#侧栏回看与公式排版)。
