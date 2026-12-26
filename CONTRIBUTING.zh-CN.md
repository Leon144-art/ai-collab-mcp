# 参与 AI Collab MCP

[English](CONTRIBUTING.md) | **简体中文**

欢迎反馈 Beta 使用中的问题、提出功能建议或提交改动。仓库的 [Issues](https://github.com/Leon144-art/ai-collab-mcp/issues/new/choose) 提供故障和功能建议两种表单。涉及越权、凭据或私聊泄露时，请先阅读[安全报告说明](SECURITY.zh-CN.md)。

## 本地开发

先用 `git status --short --branch` 和 `git remote` 确认本地改动和远端。已有合适的分支可继续使用，有未提交改动或分支已分叉时先[核对基线](docs/zh-CN/development.md#核对基线)。

从个人 fork 贡献时，若原仓库已配置为 `upstream`，可从它的主分支开始新工作。

```sh
git fetch upstream && git switch --no-track -c fix/result-index upstream/main
```

按实际远端和任务替换示例名称。直接克隆原仓库时通常将两处 `upstream` 换成 `origin`。

纯文档改动请检查链接、锚点和示例，并运行 `git diff --check`。修改代码时使用 Node.js 22+，首次在独立克隆或开发工作树中执行 `npm ci --ignore-scripts`。构建会替换当前目录的 `dist/`，请避开日常客户端使用的目录。测试使用临时状态和模拟 CLI，无需真实模型账号。

按[改动定位](docs/zh-CN/development.md#改动定位)选择相关测试，涉及多个模块时补测它们之间的交互。例如，只改结果索引时可以运行以下命令。

```sh
./node_modules/.bin/tsc && node --test test/result-view.test.mjs
```

[测试范围与构建方式](docs/zh-CN/development.md#选择测试范围)列出了页面、运行包和完整回归的适用条件。PR 中写明本地已验证的内容和交给 CI 验证的部分。

## 提交改动

1. 围绕一个具体问题准备改动。新增平台时，把 CLI 差异放在适配器里，保留现有平台和旧会话的行为。
2. 为行为变化补充可复现的测试。权限变更应同时覆盖允许和拒绝的情况。不要把真实配置、个人观察或聊天记录放进测试样例。
3. 按独立目的组织提交。用 `git diff --cached` 和 `git diff --cached --check` 检查暂存内容和格式。用户可见的变化请同步[使用说明和更新记录](docs/zh-CN/development.md#文档与更新记录)。
4. 核对整组提交，将分支推送到自己的 fork 或有写权限的远端，向原仓库的 `main` 提交 PR。按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)说明动机、验证结果和未覆盖的情况。涉及性能时写清调用次数、读写量或耗时的变化。区分模拟测试和原生客户端实测。
5. 查看最新提交对应的检查结果。收到反馈或 CI 报错时，先复现相关问题，补测后更新原 PR。普通文档改动可能没有 CI 运行，写明实际做过的检查即可。

项目采用 [Apache License 2.0](LICENSE)。引入第三方代码或资源时，请标明来源和许可，并保留适用的声明。
