# 开发规范

[English](../development.md) | **简体中文**

在仓库根目录执行命令。先看 [AGENTS.md](../../AGENTS.zh-CN.md) 的交付约定，随后按任务查表。运行参数见 [工具参考](reference.md)。

## 运行边界

- MCP 的 `server.ts` 校验工具请求、决定等待和回传方式。`Manager` 在本机协调发起、续接、取消和恢复。等待断开只结束本次读取，后台 worker 独立执行。后续写入口也要经过同一组校验和任务锁。
- `Store` 中的 `task.json` 保存任务状态和轮次关系。启动前锁内预留续接，worker 在调用前复查模型许可，运行中检查撤销。`.closed-v1` 缓存已结束的任务 ID 和创建时间，供历史枚举和防止复用旧 ID 使用。Markdown、网页和 MCP 摘要从任务生成，不参与授权或续接判断。
- 平台声明描述已接入的能力。`settings.ts` 统一解析 CLI 路径，供模型发现、档位探测和执行共用。共享层校验能力组合，适配器负责原生命令、沙箱参数和事件解析。新增平台不借用其他平台的探测命令。
- 运行包分开构建服务、worker、记录导出、查看器和原生驱动。只读查看器按需启动，独立订阅状态。原生界面由 worker 按任务启动驱动，使用平台自己的执行通道。

## 改动定位

下表中的实现路径默认相对 `src/`，`scripts/` 和 `guidance/` 位于仓库根目录。测试栏给出 `test/<名称>.test.mjs` 的名称。先查对应符号及其调用方，跨越接口时再沿依赖追踪。

| 改动 | 先查实现 | 优先验证 |
| --- | --- | --- |
| MCP 声明、参数、回传 | `server.ts` 注册、`manager.ts` 的 Schema、`types.ts`、`responses.ts` | `mcp`、`manager` |
| 精简查询与候选上限 | `task-query.ts`、`recent.ts`、`Store.activeCandidates`、`Store.recordActive` | `task-query`、`mcp`、`agy-replay` |
| 模型工具偏好与预选范围 | `permission-defaults.ts`、`card-defaults.js`、`replay-defaults.js`、`replay.ts`、`Manager.startNew`、`Manager.previewCardTurn`、`inline.ts` | `card-approvals`、`permissions`、`inline`、`agy-replay` |
| 卡片申请、一次性确认与运行中审批 | `permission-draft.ts`、`card-approvals.ts`、`providers/agy-acp.ts`、`providers/claude-review.ts`、`providers/codex-app.ts`、`inline-server.ts`、`inline.ts`、`card-sync.js`、`inline.html` | `card-approvals`、`permissions`、`inline` |
| 用户权限上限、执行前和运行中检查 | `model-policy.ts`、`task-capabilities.ts`、`manager.ts`、`worker.ts`、原生驱动 | `model-policy`、`task-capabilities`、`native-view` |
| 历史空间、归档与清理 | `settings.ts`、`history.ts`、`store.ts`、`scripts/history.mjs` | `history`、`records`、`portable`，只用临时状态 |
| Codex App Server、原生侧栏、运行中插话 | `providers/codex-app.ts`、`providers/codex-sidebar.ts`、`steer.ts`、`worker.ts` | `codex-app`、`session-controls` |
| 消息发送前的撤销与立即发送 | `send-grace.js`、`composer.html`、`session-panel.html`、`inline.html` | `send-grace`、`inline` |
| Codex 和 Antigravity 侧栏回看 | `replay.ts`、`replay.html`、`replay-client.js`、`replay-organizer.js`、`replay-motion.js`、`replay-projects.ts`、`replay-pane.js`、`inline-server.ts`、`history-bin.ts`、`history.ts` | `agy-replay`、`history`、`inline` |
| 子进程环境、CLI 探测与错误脱敏 | `cli-environment.ts`、`diagnostics.ts`、`worker.ts`、`providers/index.ts` | `boundaries`、`native-view`、`effort`、`antigravity` |
| 内嵌协作卡片、实时更新、卡片插话 | `inline-server.ts`、`inline.ts`、`inline.html`、`inline-format.ts`、`Manager.continueFromCard` | `inline`、`mcp`、`bundle` |
| 任务创建、续接、并发、取消与恢复 | `manager.ts` 的 `start / followup / cancel`、`store.ts`、`worker.ts` | `manager`、`sessions` |
| 消息来源、目标、轮次与只读范围 | `routing.ts`、`Manager.followup`、`Store.read`、`viewer.ts` 的 `choose / send` | `manager`、`mcp`、`bundle`、`session-controls` |
| 等待、长回复、选择读取 | `task-wait.ts`、`result-view.ts`、`Manager.get` | `task-wait`、`result-view`、`mcp` |
| 模型选择、配置和思考强度 | `model-config.ts`、`effort.ts`、`settings.ts` | `model-config`、`effort` |
| 模型禁用、撤销和运行中停机 | `model-policy.ts`、`manager.ts`、`worker.ts` | `model-policy`、`manager`、`bundle` |
| 能力声明、权限和运行参数 | `platforms.ts`、`task-capabilities.ts`、`providers/index.ts`、对应适配器 | `platforms`、`task-capabilities`、`manager` 或平台测试 |
| 原生会话操作 | `session-controls.ts`、`providers/session-*.ts` | `session-controls`、`bundle` |
| 发起方准备和按需观察 | `guidance.ts`、根目录 `guidance/` | `guidance`、`mcp` |
| 本地记录和导出 | `records.ts`、`Store.write`、`task-details.ts`、根目录 `scripts/export-records.mjs` | `task-details`、`records`、`manager` |
| 独立会话、档位和压缩入口 | `operator-session.ts`、`session-panel.html`、`Manager.startFromUser / compactFromUser` | `interact`、`session-controls`、`model-config` |
| 本人入口、接管、排队、私聊与通知 | `interact.ts`、`Store.checkControl`、`Manager.continueFromUser`、`routing.ts` 的 `publicTurn`、`composer.html` | `interact`、`manager`、`bundle` |
| 显示默认值、进程复用、事件推送 | `view-defaults.ts`、`view-client.ts`、`viewer.ts` | `mcp`、`bundle` |
| 回放、详情权限与文件活动 | `viewer.ts` 的 `Feed`、`view-data.ts`、`viewer.html` | `view-history`、`bundle`、`interact`、`viewer` |
| 卡片、回看和网页的公式 | `markdown-core.mjs`、`temml.mjs`、`inline-markdown.mjs`、`view-markdown.mjs`、根目录 `scripts/build.mjs` | `inline`、`agy-replay`、`viewer` |
| 工具轨迹、页面和排版 | `harness.ts`、`viewer.html`、`view-appearance.ts`、`view-*.mjs`、`view-style.css` | `viewer`、`bundle` |
| 原生界面 | `native-view.ts`、`providers/*-native.ts`，终端使用 `native-terminal.ts` | `native-view`、`antigravity` |
| [升版准则](#升版准则)、清单同步与握手 | `scripts/version.mjs`、`scripts/build.mjs`、`version.ts`、`inline.html` | `version`、`locale`、`portable` |
| 构建、依赖与运行包 | `scripts/build.mjs`、`scripts/package-runtime.mjs`、`scripts/client-config.mjs`、`scripts/compact.mjs` | `portable`、`bundle`、无依赖检查 |

公开内嵌回答生成时，任务元数据保留前 8,192 个 UTF-16 码元，超出部分随现有进度更新追加到临时文件 `preview.bin`。卡片按当前位置收取增量，折叠后跳过后续正文。结束时清理预览，以最终回复为准。

提问和材料合计超过 8192 个 UTF-16 码元时只写一次。详细模式下，工具输入输出达到 512 码元后各自最多追加一次，每轮独立文件上限 2 MiB。修订值、超限或追加失败的内容随状态内联保存。先写数据再原子替换索引，未引用的尾部不参与回放。旧格式和小任务无需迁移。备份、恢复与导出以任务目录为单位。

每条已选会话只监听末轮。每到第 8 轮的整数倍，启动成功后在根任务目录更新 `.tail-v1`，内容仅为这一轮的任务 ID。用早期 ID 打开时先校验归属和前后链接，再读取余下的轮次。缺失或损坏时沿后继查找，走过至少 8 条链接后补建。该文件只用于显示，不参与续接和鉴权。从末轮打开跳过查找。回放从末轮往前读取，按 8 轮、问答及错误合计 131,072 个 UTF-16 码元分页，单轮超出时保持完整。分页边界可能多读一轮以判断是否放得下。详情接口复用现有凭据，同时检查会话、轮次和私聊范围。仅展开文件活动时解析已存工具参数，不访问所列路径。

公开 Codex App Server 轮次在生成期间按需接收同轮插话。每个活动轮次有一个随机本机 IPC 端点，Unix 使用私有目录中的套接字，Windows 使用命名管道。最多同时处理一条投递，随轮次退出释放，无额外轮询。运行记录和卡片只展示同轮确认过的插话，不能输出端点密钥。分组首次创建使用独立锁，不占任务启动锁。

本人交互由 `viewer.js --interact` 单独启动，仅在该入口加载 `interact.js`、`composer.html` 和 `session-panel.html`。新建会话只把本人明确创建的任务加入当前窗口。打开面板读取本地许可和能力声明，选择模型才查询档位，复用配置模块的缓存。MCP 的只读进程没有写路由。每次交互启动一个本机进程，最多监听 8 条会话的末轮。排队复用文件变更事件，正文只留在内存。控制标记由同一任务锁协调。服务与交互入口共享构建模块，更新时整体替换 `dist/`，不得只复制入口脚本。

### 界面语言

同一处界面文案的两种语言放在一起维护。标签使用 `ui('中文', 'English')`，静态 HTML 文本和属性使用 `{{中文|English}}`。HTML 脚本中的两个参数只能是字符串或模板字面量，插值表达式应无副作用。构建时先选择语言，再组装渲染器。比较和路由使用稳定标识，保留消息、路径、代码和工具输出原文。

`locale.ts` 在服务启动时确定回退语言。`server.ts` 在客户端获取工具列表前读取初始化元数据。单次调用的语言与服务不同时，才通过异步上下文隔离。独立网页按状态目录和语言复用套接字。

`scripts/ui-templates.mjs` 编译固定语言模板和自动选择模板。`src/card-locale.js` 复用 `ui/initialize` 响应，在创建控件前选定语言，只处理静态标签和属性。页面通过已有的应用调用传回语言。每次读取资源只加载一个模板和共享离线渲染器。构建回看页时合入导航和共用的模型偏好表单，去掉实时卡片的下轮权限编辑器。语言判断不增加轮询、文件探测或模型调用。运行 `locale`、`agy-replay` 和受影响页面的测试，验证中英文固定模式及自动模式下实时卡片和回看页都能加载。页面体积用作性能排查参考。只有客户端文档明确要求或能复现加载上限时，才据此设置硬限制。

### 元数据查询开销

保留旧版无参数列表。精简查询跳过完整任务盘点、模型发现和提问材料加载。启动时复用已有并发检查的结果，加入新 ID，在原锁内原子替换 `.active-v1`。查活跃状态最多核对八份任务快照。缺少提示文件时最多检查 16 个目录项、八个候选，超过上限标记为不完整。进度更新不写提示文件。并发准入和写入冲突检查仍走原有盘点流程。

检索最近会话复用回看索引，每次只取 32 KiB，最多核对 20 个会话。只需要首轮字段时跳过尾轮定位，否则从已验证的定位点最多前进八轮。仅在需要标题时读本地改名记录。任务快照可能包含回答，字段选择器只回传指定的元数据。索引缺失时不扫描历史，不把未知数量报成零。

### 权限面板验收标准

- **布局**　名称左对齐，当前值右对齐。工作区、审批、工具与生效范围分开呈现，每项设置只显示一次。实时审批不可用时，可以展开查看原因。对话和发送控件始终可达。
- **显示**　用构建后的卡片检查中英文、浅色和深色、320 像素窄栏和常用桌面宽度。无横向溢出、文字截断和操作重叠。检查键盘焦点是否可见，系统要求减少动态效果时关闭过渡动画。
- **菜单**　检查每行高亮底色左右留白，尤其注意展开动画的裁切。实测重复点击、点外部、Esc、Tab、方向键和选中。菜单不出视口，不遮挡触发按钮。
- **行为**　展开面板不发请求。编辑时取消发送倒计时，只保存变更项。验证不发消息由 AI 续聊、重新挂载、单轮恢复、会话沿用、旧版本写入冲突和审批期间撤销。回看不能发送消息或批准申请。
- **存储**　`permission-draft.ts` 在任务锁内原子替换当前轮次的 `.next-permissions.json`，只保存修订标识和申请的设置（可能包含路径）。撤销后只保留标识。可输入卡片在挂载、刷新或同一进程内另一张卡片修改时读取。续聊在审批前和申请启动的锁内各核对一次，启动后清除。不遍历历史、不调用模型、不新增订阅。文本框会合并 350 毫秒以内的连续输入。
- **模型偏好**　新协作启动和可交互权限预览各按平台和解析后的模型 ID 读取 `.model-defaults-v1/` 下的单个文件。普通续聊及无变化等待不读。回看页打开「模型权限」时，用列表密钥发一次 `replay_event`，读取有大小限制的策略（64 KiB）及至多一份模型偏好。只在首次加载返回已放行 ID，切换模型时重新核对策略并只读所选项。无需扫描历史、探测 CLI 或新增订阅。保存时由 `replay_manage` 在存储锁内复核策略，复用 `permission-defaults.ts` 和实时卡片的修订校验。覆盖空历史、过期编辑、跨平台同名模型、策略变化、显式覆盖和扩权确认。
- **同步开关**　检查点击、双向拖动、方向键和设置页联动。空闲数字只用一次分步动画，最后一次等待按剩余时间缩短，不增加计时器、订阅或逐秒 RPC。
- **空闲开销**　检查每张可见实时卡最多一个等待请求，覆盖侧栏识别、手动开关、35 秒空闲暂停、隐藏与卸载。文件监听正常时，空闲常驻卡等待上限从 12 秒延至 20 秒。无变化时不读取正文或权限。参见 [MCP Apps 显示模式](https://github.com/modelcontextprotocol/ext-apps/blob/main/src/generated/schema.ts)和[卡片默认行为](reference.md#内嵌协作卡片)。
- **停止与同步**　在同一轮打开两张卡片，一张排队，另一张停止。确认只发一次停止请求，两张卡片最终状态一致，排队消息未启动，未新增轮询。旧轮次点击和只读入口不能停止当前轮次。核对中英文的回答方和静默同步提示。

### 侧栏回看与公式排版

- **流式排版**　`inline.html` 复用已有预览更新，`markdown-core.mjs` 解析当前已加载正文。进度和错误保留纯文本。验证跨片段语法、重复快照、外链仅在全文加载后激活，以及卡片和回看页的体积。
- **文件引用**　`file-reference.ts` 解析路径和行列，`file-link.mjs` 负责查看和复制。`open-reference.ts` 只在显式开启本机定位并收到打开请求时加载。用模拟编辑器验证卡片绑定、路径范围和私聊隔离。见[文件引用](reference.md#文件引用)。
- **入口发现**　`inline-server.ts` 在客户端初始化后选择工具元数据。Codex 的本地 App Server 在实测中以 `codex-mcp-client` 连接，未声明 UI 扩展。按该名称返回 [OpenAI 全局入口](https://developers.openai.com/plugins/build/extensions#sidebar-apps)所需的 `openai/ui.entrypoints`。CLI 可能使用同一个名称，是否显示入口由宿主决定。[Antigravity](antigravity-replay.md) 保留原有的双能力检查。客户端名称和能力都不能验证用户身份。
- **访问边界**　`replay_collaboration` 和 `replay_event` 仅供页面调用。列表和详情通过 `_meta` 回传。导航只接受读取操作。通过独立的页面专用工具 `replay_manage` 整理本地记录并保存模型偏好。两个接口都不能发送消息、订阅实时进度或使用实时卡片的绑定。回看与卡片各自最多保留 32 个绑定，子会话仍受访问检查。只连接受信的本机宿主。
- **历史管理**　归档标记保存在索引行。迁移历史空间时保留状态和可读副本目录下各自的 `.trash-v1`。用临时记录验证恢复、任务忙碌、文件变化、回滚、错误密钥及过期或重复确认。只在用户操作时预览所选会话或整个回收站，统计文件大小时不读取工具结果正文。预览凭证只通过应用元数据返回。移动时在共享锁内核验目标，移出后只删除清单中的文件。
- **读取成本**　发现入口不读取历史。「最近」和「已归档」每页最多读 32 KiB 的 Markdown 索引，核对最多 20 个候选项。打开回收站时按需列出其目录名，每页最多读取 20 个首轮任务。打开或归档会话时定位末轮，旧记录缺少定位提示时可能沿该会话逐轮查找，回看不写入提示。历史每次最多加载 4 轮，页面最多保留 16 轮，正文每页 8,192 个 UTF-16 码元，展开后每次最多合并读取 8 页。空闲时无轮询、文件监听或额外端口。
- **项目整理**　每次翻页按历史空间读取可选的 `.replay-projects-v1.json`，每批核对 4 个候选项，各检查一份可选的 `.replay-v1.json`。仅在明确编辑时加锁写入，浏览不回填历史。验证跨页归组、同名目录、拖入折叠项目和回收站恢复。仅在打开位置窗口时请求绝对路径。
- **动效**　在长项目列表中拖动会话，跨过标题与会话行，靠近边缘滚动，按 Esc 取消，再试着放进已折叠的项目。模拟保存延迟和失败，检查返回原位的过程。只有有效放下才可发送移动请求。快速切换分类，在折叠中途反向展开。用 320 像素窄栏和桌面宽度检查过渡全过程，覆盖减少动态效果及首条实时数据延迟的情况。
- **右侧面板**　客户端支持 `aux_pane` 时，`pane_collaboration` 在应用元数据返回面板凭证。点击接入后，`pane_connection` 单独分配实时绑定。返回时释放当前等待，不停止工作进程。回看不能取得审批凭证或实时密钥。面板与卡片共用渲染器，按需加载，不增加独立轮询。
- **公式**　卡片和回看页共用自包含资源。Temml 随页面传输，首次遇到公式才初始化，不从外部加载脚本。翻页重排时复用同一正文中位置、原文和显示模式不变的公式节点。独立网页仍按需加载公式模块。改动后在两种 MCP 页面核对代码片段、跨页公式和失败回退。

## Git 工作流

小改动核对基线后直接修改，按[影响范围验证](#选择测试范围)并审阅差异。分支、合并、推送和部署各自按需进行。讨论和只读检查可直接使用本地信息。

### 核对基线

用 `git status --short --branch`、`git diff --stat`、`git diff --cached --stat` 和 `git worktree list` 识别已有改动和分支所在目录。未跟踪文件看状态列表。保留与本次无关的内容，范围有重叠时先核对差异和归属，不自动 stash 或重置。

新一轮开发默认先用 `git remote` 和 `git branch -vv` 确认目标仓库与分支，再 fetch 对应远端。功能分支可能没有上游，或只跟踪个人 fork。比较时选实际要合入的目标分支。以下示例假定原仓库是 `origin`，本地已有 `main`。

```sh
git fetch origin && git rev-list --left-right --count main...origin/main
```

左列为本地独有提交数，右列为远端独有提交数。fetch 更新本地的远端跟踪引用，工作区和当前分支保持原样。

| 比较结果 | 处理方式 |
| --- | --- |
| 两列为零 | 沿用当前基线。 |
| 只有右列非零 | 新分支可直接基于已确认的 `origin/main` 创建。需要同步本地 `main` 且已获授权时，在它所在的工作树执行 `git merge --ff-only origin/main`。 |
| 只有左列非零 | 先核对本地独有提交的归属，再决定是否包含在开发基线和后续推送中。 |
| 两列都非零 | 用 `git log --left-right --oneline main...origin/main` 查看双方提交。核对依赖与冲突，按授权整合，避免直接 pull 或覆盖任何一侧。 |

同一任务复用近期检查，长时间间隔、并行交付或收到远端更新提示时再刷新。刚克隆且基线明确时可省去重复 fetch。仅本地工作、无远端或获取失败时，基于可确认的本地提交继续独立工作，注明未核实的远端状态。依赖最新远端的步骤待核实后再做。

### 分支、并行开发与提交

1. **选择工作目录。** 小修订可沿用合适的当前分支。需要独立评审、分阶段交付或隔离风险时考虑功能分支。会影响日常运行包、需要并行构建或长时间独立开发时优先使用单独的 worktree。按需复用，名称与数量由任务决定。新工作树只继承所选提交，依赖未提交的实现时先核对基线。
2. **规划提交。** 按目的和依赖排序，功能与对应测试、接口说明一起交付。无关修复、重构或独立文档另组。同一文件跨组用 `git add -p`。不要为凑数量拆出无法构建的中间状态。
3. **协调并行改动。** 多人或多个 AI 协作时，约定各自负责的文件或段落、共享接口、集成顺序和验证分工。共享文件有变化时重读相关片段。避免在同一目录同时构建或操作暂存区。交接时带上基线、改动范围和已验证结果，集成后补测接口与受影响的行为。
4. **审阅与提交。** 指定文件暂存，检查 `git diff --cached --stat`、`git diff --cached` 和 `git diff --cached --check`。若混有他人的暂存内容，隔离本组，不能直接提交整个索引。未跟踪文件另查。排除凭据、个人策略、会话记录、日志、构建产物和依赖。提交后核对 `git log -1 --oneline` 及剩余状态。
5. **交付。** 按仓库已有风格用简短的 `feat:`、`fix:`、`docs:` 等标题描述结果。保留用户作者身份，不自动附加 AI 署名。每当一组功能可独立验收时，主动说明是否建议合入、目标分支和验证依据。

本仓库目前使用原生 Git。有 `.git-project.json` 时遵循适用的 `git project` 规则，包括状态检查、分组及提交前审计。无需为普通任务初始化配置。

例如，先提交能独立使用的消息路由和隔离测试，再提交使用该接口的界面、交互测试与使用说明。若两部分必须同时升级才能运行，则合为一次提交。

### 文档与更新记录

合并前按本次交付的全部改动核对文档。若直接在主分支提交，提交前完成同一检查。仅更新受影响的入口。

- **用户能感知的变化**　写入 [CHANGELOG 的「尚未发布」](../../CHANGELOG.zh-CN.md#尚未发布)。写明适用条件、默认行为和对已有会话的影响。涉及重载、权限或迁移时写出升级步骤。纯内部重构无需逐条记录。
- **使用入口与参数**　[README](../../README.zh-CN.md) 保留选择入口和最短用法，参数与边界写入[工具参考](reference.md)。独立运行包以 [portable.md](portable.md) 为首页，检查其中的操作能否脱离源码仓库完成。
- **文档层级**　发起客户端列配置入口，接收平台并列说明各自的认证方式和限制。对话工具逐项设同级标题，页面内部工具单列。新增平台时检查各能力表，包括不支持的项目。核对两版目录、示例、菜单名称与跳转链接。
- **阶段与验证**　阶段结论改变时同步[交互计划](interactive-collaboration-plan.md)的当前状态。区分模拟测试、原生客户端实测和待验证项，保留历史实验的条件和结论。

### 升版准则

合并前检查自上次发布以来的整批改动，按影响最大的一项决定升版幅度。Beta 阶段使用 `0.x.y`。只有需要提前试用某个候选版本时，才加 `0.3.0-beta.1` 这样的预发布后缀。更新日常 Beta 运行包前，先对比在用版本和待安装版本。若用户能感知的行为发生变化，版本号却相同，建议整批改动至少升一次修订号，例如从 `0.3.0` 升到 `0.3.1`。重复构建或安装同一批改动沿用原版本号。

| 变更范围 | Beta 阶段 | 从 1.0 开始 |
| --- | --- | --- |
| 纯文档、测试或不改变行为的内部重构 | 通常不升版 | 通常不升版 |
| 兼容的修复、性能优化或小幅界面调整 | 升修订号，例如 `0.2.1` | 升修订号 |
| 新增接收平台、兼容的新功能或重要交互变化 | 升次版本号，例如 `0.3.0` | 升次版本号 |
| 现有接入方式无法继续兼容 | 升次版本号并写迁移说明 | 升主版本号并写迁移说明 |

重点核对工具输入与返回值、默认权限、用户配置、旧记录读取和会话续接。出现不兼容变更时，在两份更新日志中写明受影响的用户、原有行为、迁移步骤与回退限制。上述接口稳定且项目准备好承诺向后兼容时，再升到 `1.0.0`。

1. **确定版本。** 获准升版后，只手动修改 [package.json](../../package.json) 的 `version`。运行 `npm run version:sync` 同步 `plugin.json` 和 `package-lock.json` 里的两处项目版本，再核对差异。同步命令不会升级依赖或改动 Git 历史。
2. **核验版本。** `npm run version:check` 只读检查。普通构建和独立运行包构建也会在打包前检查版本是否一致。MCP 服务、Codex 会话和压缩握手、卡片与回看的应用信息、独立运行包清单共用项目版本。界面资源编号、协议日期、权限配置格式和第三方 CLI 版本独立维护。修改版本机制时，运行 `version` 测试并按影响范围核对构建产物或握手信息。
3. **记录发布状态。** 发布前将改动留在「尚未发布」，注明目标版本，不填发布日期。获准发布后，将两种语言的条目移到带日期的版本小节，保留空的「尚未发布」入口。`vX.Y.Z` 标签与 GitHub Release 对应同一个已验证提交。升版授权不包含打标签、推送、发布或替换日常运行包。

### 合并与收尾

合并前复查[目标基线](#核对基线)、源分支及各自工作树。用 `git log --left-right --oneline <目标>...<来源>` 查看双方独有提交，用 `git diff --stat <目标>...<来源>` 查看来源自共同基线以来的改动。确认待交付内容已提交，审查兼容性和相关测试，涉及性能时对照基线。已有合并授权时再执行。

- **独立功能分支**默认在目标分支执行 `git merge --no-ff <功能分支>`。即使可以快进，也创建合并提交，保留功能提交和分叉关系。合并说明写清来源和功能，便于用 `git log --first-parent --oneline` 回顾主要交付。
- **其他场景**按提交关系、审查需求和目标分支约定选择。例如同步上游且本地没有独有提交时，可用 `--ff-only`。双方都已推进时，先检查冲突和行为兼容性，验证整合结果。来源已完全合入时无需再合并。
- 用户明确指定其他策略时按其要求执行。未经明确授权，不压缩提交（squash）、变基或改写历史。

遇到冲突时用 `git diff --name-only --diff-filter=U` 定位未解决的文件，对照双方意图逐处处理，避免整批选择某一侧。涉及权限、数据兼容性等未决取舍时保留现场，先厘清要求。即使 Git 自动合并成功，也要检查双方对同一接口、默认值和状态格式的假设。

合并后核对目标分支的提交图、实际差异和工作树状态，按风险验证整合结果。`git branch --merged` 只能判断已提交的历史。清理前在对应工作树检查暂存、未暂存、未跟踪文件及被忽略的 `.state/`、`conversations/`、`guidance/` 等本地数据，确认没有客户端、进程或协作者仍使用该目录。仅按授权移除不再使用的工作树或分支，遇到保护提示先查原因。

### 推送与 CI

- **推送前**　明确推送授权、远端和目标分支。核对远端引用是否仍有效。已有目标分支时用 `git log --oneline --stat <远端>/<目标>..HEAD` 检查全部待推提交，按需用 `git show <提交>` 核对内容，留意中途加入又删除的敏感资料。首次推送新分支时与拟合入的基线比较。按目标仓库约定选择 PR 或直接推送。
- **远端有变化**　遇到非快进拒绝时重新 fetch 并核对分叉。按授权处理新增提交，避免强推或绕过保护。
- **推送后**　核对远端分支指向的提交及其对应的 [CI](#选择测试范围) 运行。区分未触发、排队、通过、失败和取消。失败时从首个有效报错定位，优先复现相关用例。合入、发布、更新日常运行包分别按授权执行。

## 开发环境与验证

Node.js 22+。工作树各有自己的 `node_modules/`、`.test-dist/` 和 `dist/`，也要检查环境变量是否显式指向共享状态。日常客户端配置、登录、模型开关位于仓库之外，工作树不会隔离它们。

### 选择测试范围

默认从[改动定位](#改动定位)表选能验证本次行为的最小一组用例。跨模块时补测相关接口和数据流。提交、合并、更新日常运行包本身都不要求本地跑全套。

- **复用已有结果**　核对测试覆盖的代码、构建产物和环境。相关输入未变时，复用本轮、子代理或同一提交的 CI 结果。修复后先重跑失败用例及受影响的相邻路径。新增改动只补验证缺口。
- **扩大范围**　定向测试暴露跨模块异常时，沿调用链补测。只有关键风险难以通过定向测试覆盖，或用户、发布流程明确要求全量验证时，才在本地执行 `npm test`。执行前简要说明原因。
- **与 CI 分工**　[GitHub Actions](../../.github/workflows/ci.yml) 在推送到 `main` 或提交 PR 时用 Ubuntu 和 Node.js 22 执行 `npm test`。只改 Markdown、`docs/` 下的文档和演示素材或 Issue 表单时跳过 CI。独立运行包用 `docs/portable.md` 和 `docs/zh-CN/portable.md` 作为中英文 README，修改任一份仍会触发 CI。文档与代码一起改时照常运行。随时可以手动启动工作流。通用回归交给 CI，尚未完成的检查标为待验证。macOS 专属行为和桌面显示在本地做定向验证。

### 定向测试命令

审批相关改动按需选择。`npm run test:permissions` 测卡片协议，`npm run test:permissions -- ui` 只测弹窗，`npm run test:permissions -- policy` 测权限范围和平台规则。可按用例名缩小范围，例如 `npm run test:permissions -- card preflight`。界面用例直接读取源码，后端用例在 `.test-dist/` 增量编译，使用临时状态和模拟 CLI，结束后清理测试数据。命令不重建 `dist/`。改动打包逻辑或页面体积时再单独核对成品。

首次开发、锁文件更新或精简后需要恢复依赖时使用 `npm ci --ignore-scripts`。用例所需的产物已与当前源码一致时，直接执行表中的 `node --test` 部分。同一批验证只构建一次。

| 场景 | 在开发目录执行 |
| --- | --- |
| 仅改文档 | 检查受影响的链接、锚点、命令、示例和 `git diff --check`，无需安装依赖 |
| 只读取 `.test-dist/` 中的模块 | `./node_modules/.bin/tsc && node --test test/result-view.test.mjs` |
| 只读取 `dist/` 中的服务或页面 | `npm run build && node --test test/agy-replay.test.mjs` |
| 同时依赖两种产物 | `./node_modules/.bin/tsc && node scripts/build.mjs && node --test --test-concurrency=1 test/inline.test.mjs test/viewer.test.mjs` |
| 检查已有运行包 | `npm run check:runtime` 直接检查已有 `dist/`，无法验证尚未构建的源码 |

只验证某个行为时，用 `node --test --test-name-pattern="standalone iframe" test/agy-replay.test.mjs` 这样的命令筛选用例。核对测试名称和实际执行数量，匹配到零项时不能报告通过。

**验证要匹配风险。** 协议变更覆盖旧客户端、省略参数、显式覆盖和非法组合。状态变更覆盖取消、重连、重复事件和进程中断。权限变更覆盖拒绝路径，确认拒绝时没有启动 CLI。界面改动验证真实操作及同步，在报告中区分模拟事件、原生运行和实际可见效果。

**性能要有对照。** 保持输入和环境一致，选取相关指标，如启动次数、读取字节、回传长度、等待延迟、空闲进程或内存。比较关闭和开启功能两种情况，同时检查答案完整性。区分字符数、模型报告的 token、缓存命中和实际计费。历史数据仅见 [早期验证记录](verification-history.md)。

### 运行包与真实测试

- `npm run portable -- ../ai-collab-runtime` 从源码独立构建到新目录，不复用旧 `dist/`。仅加入指定脚本、模板、插件描述、运行说明和带第三方声明的编译产物。禁止复制本机配置、观察笔记、状态和测试数据。`portable` 测试使用临时用户目录验证四种客户端配置生成结果、停用和迁移后的历史续接。真实宿主加载、登录和计费另验。

- `scripts/build.mjs` 将服务、worker、记录导出、查看页和原生驱动分别打包，排版资源按需加载。保留 `dist/THIRD_PARTY_NOTICES.txt` 及随包法律注释。只在验证完成且需要精简时执行 `npm run compact`。它会移走依赖，检查通过后删除 `node_modules/` 和 `.test-dist/`，失败则恢复依赖。日常运行保留 `dist/`、`guidance/` 和项目的 ESM 配置。
- 自动回归用临时策略、模拟 CLI 和隔离目录。执行 `npm run smoke` 会消耗真实额度，默认每个指定平台发起一轮并续接一轮。先确认用户授权、平台、完整型号、许可与会话能力。按平台用 `AI_COLLAB_SMOKE_<大写平台ID>_MODEL` 指定模型。单次模式只发一轮并核验续接受阻，须先确认平台支持。

真实测试前先确认运行包对应待测源码，缺少产物或产物过期时再恢复依赖并构建。下列示例互相独立，仅在需要核验对应路径时选择一条。

```sh
AI_COLLAB_SMOKE_CODEX_MODEL='<已选模型ID>' npm run smoke -- codex
AI_COLLAB_SMOKE_CLAUDE_MODEL='<已选模型ID>' npm run smoke -- claude
AI_COLLAB_SMOKE_CODEX_MODEL='<已选模型ID>' AI_COLLAB_SMOKE_CLAUDE_MODEL='<已选模型ID>' npm run smoke -- --single-use codex claude
```

### 更新日常运行包

只在需要更换在用版本且已有授权时执行。独立运行包按[升级和回退说明](portable.md#升级回退和停用)操作。源码安装按以下风险点检查。

1. **确认版本和位置。** 核对客户端实际使用的 `dist/server.js`、待部署的提交和未提交差异。确认状态目录、会话副本、历史空间和共用该安装的客户端。保留登录、外部策略和环境变量。
2. **准备切换。** 复用已验证且与待部署源码一致的产物，或在隔离目录构建。先处理待投递消息，等活动任务结束。保留可恢复的旧运行包，涉及数据格式或目录变化时先备份相关数据。
3. **切换和验收。** 整套更新运行文件，避免新旧模块混用。逐个重载相关服务，按[接入检查](../../README.zh-CN.md#快速开始)确认工具可发现且可调用。涉及会话时用已知任务 ID 检查历史，涉及界面时重新打开页面。无需为此发起新模型对话。
4. **异常回退。** 先核对实际加载路径和首个错误。需要回退时恢复旧运行包并复查。若旧版无法读取新数据，保留新记录，使用升级前的独立副本验证恢复。

## 接入新平台

1. 先核对原生 CLI 的版本、协议和限制。在 `src/platforms.ts` 登记会话、权限及可选能力，区分已有证据、待实测和未接入。保留未指定能力时的旧行为。
2. 在 `src/providers/` 实现 `invoke` 和 `parse`，由 `index.ts` 注册，共用协议见 `protocol.ts`。任务材料走标准输入，防止文本被当作 shell 命令。区分进程退出、工具错误、原生终态和会话 ID。
3. 按能力接入可执行文件、模型配置、思考强度、权限和会话操作。只为已支持的操作注册驱动。平台没有等价能力时明确告知，不能默默放宽权限或重发。
4. 同步模拟 CLI、临时策略、声明、测试、示例和 [工具参考](reference.md)。覆盖启动、续接或明确拒绝、错误、取消、长输出及禁用拦截。平台观察属于发起方可选资料，不是适配器前置条件。
