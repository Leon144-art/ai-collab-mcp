# Security Policy

**English** | [简体中文](SECURITY.zh-CN.md)

If another session can read a private turn, a disabled model can still be invoked, or a recipient bypasses a declared permission boundary, please report it privately. Protect affected data first even before confirming the root cause.

## Reporting Privately

Use **Security → Advisories → Report a vulnerability** in this repository. If that entry is unavailable, contact the maintainer through an existing private channel. If no private channel is available, open an issue solely requesting private contact—do not post vulnerability details, reproduction steps, or affected data publicly.

Please include as much of the following as possible using temporary directories and synthetic data:

- Affected version or commit, operating system, MCP client, and relevant CLI version(s).
- What was supposed to be allowed, what actually happened, and the potential impact scope.
- Minimal reproduction steps and redacted output. Do not probe further or access others' data once the issue is demonstrated.

Never attach login files, API keys, user-only interaction URLs, full policy files, conversation directories, or raw tool output. If credentials may have been exposed, revoke or rotate them on the affected platform before handling public copies.

## Security Boundaries During Beta

Maintainers triage against current `main`. Specify the version for older reports, especially around permissions, session resumption, or history migration.

- Model allowlists are managed locally by the user. Other programs running under the same OS user account can access the same files. History scopes partition records but do not isolate OS accounts or native CLI histories.
- `read-only` restricts writes; file read scope, web tools, and shell network access depend on the underlying CLI. See [Context and Permissions](docs/reference.md#context-and-permissions).
- Prompts, answers, and some tool details may be stored locally. Protect [user interaction entry](docs/reference.md#user-interaction-entry) URLs carefully. See [History Scopes and Per-Conversation Cleanup](docs/reference.md#history-scopes-and-per-conversation-cleanup) for local cleanup boundaries.
