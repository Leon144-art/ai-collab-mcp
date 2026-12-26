# Early Verification History

**English** | [简体中文](zh-CN/verification-history.md)

The records below are preserved as observed for the implementation and local environment at the time of testing. Tool counts, defaults, and bundle sizes may have changed since. See [Tool Reference](reference.md) for current behavior and [Development Environment and Verification](development.md#development-environment-and-verification) for re-verification instructions.

## Initial Integration & Model Calls

### 2026-11-29 Local Initial Verification

- Real start and cross-process follow-up passed on Codex CLI 0.172.0.
- In a temporary directory, Codex `read-only` rejected write attempts while `workspace-write` created the requested file; `clean` context skipped test project MCP config and `AGENTS` instructions.
- Real start, reading temporary materials, cross-process follow-up, and writing a target temp file passed on Claude Code 2.1.332.
- After adding session policies, both CLIs completed start + resume in `resumable` mode, and each ran once in `single-use` mode where continuation was rejected while results remained readable.
- Live events confirmed Codex session cumulative snapshots and the distinction between Claude's `turn_main_loop` and per-model cumulative `modelUsage`. Usage was parsed directly from existing events with no extra model probes.
- A follow-up fresh Codex session discovered tools and ran guidance queries, while host approval policy blocked two launch requests before invoking the recipient model; the full cold-start flow remained unverified at that time. Model allowlist enforcement was verified with mock CLIs.

On 2026-11-30, after registering `ai-collab` in Codex, protocol discovery of the five tools then present, guidance queries, and disabled-policy launch blocking passed with the global switch off and zero real model calls. That run did not cover Claude registration or Codex tool hot-reloading.

## History Scanning & Runtime Bundles

After a 2026-11-30 performance check, history reads were parallelized in batches of up to 8 while recovery writes stayed sequential, and list queries moved policy reads outside the state lock. On a temporary directory with 28 KB output per entry (9 warmed runs, median): 250 entries dropped from 23.6 ms to 13.1 ms, and 1,000 entries dropped from 95.6 ms to 51.8 ms. Local history scanning still scales with total history size. 47 regression tests passed.

On 2026-11-30, local compaction reduced the project directory from ~53 MB to 1.3 MB (`dist/` ~796 KB) while retaining source, tests, lockfile, and task history; 48 regression tests and dependency-free runtime checks passed with Codex config and external model policy untouched.
