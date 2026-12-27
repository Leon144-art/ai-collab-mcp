import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { access, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settingsFromEnv } from './settings.js';
import { Store } from './store.js';
import { active, canPrompt, type Status } from './types.js';
import { invocation, parseEvent } from './providers/index.js';
import { ModelPolicy } from './model-policy.js';
import { sessionControlDriver } from './session-controls.js';
import { diagnostic, diagnosticLimit, redactText } from './diagnostics.js';
import { Harness } from './harness.js';
import { nativeInvocation } from './native-view.js';
import { InlinePreview } from './inline-preview.js';

const MAX_EVENT_BYTES = 8 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const settings = settingsFromEnv();
const store = new Store(settings.stateDir, settings.conversationsDir);
const modelPolicy = new ModelPolicy(settings.modelPolicyPath);
const id = process.argv[2];
if (!id) throw new Error('Missing task ID');

async function run(taskId: string) {
  let child: ChildProcessWithoutNullStreams | undefined;
  let lines: Interface | undefined;
  let requestedStatus: Status | undefined;
  let stopError: string | undefined;
  let outputBytes = 0;
  let lineBytes = 0;
  let stderr = '';
  let providerError: string | undefined;
  let turnCompleted = false;
  let pendingPoll: Promise<void> | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  let dirty = false;
  let closeInput: (() => void) | undefined;

  function signalGroup(signal: NodeJS.Signals) {
    if (!child?.pid) return;
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }

  function stop(status: Status, error?: string) {
    if (requestedStatus) return;
    requestedStatus = status;
    closeInput?.(); closeInput = undefined;
    stopError = error;
    if (!child?.pid) return;
    signalGroup('SIGTERM');
    killTimer = setTimeout(() => signalGroup('SIGKILL'), 2000);
    // Keep draining the pipe without accumulating more lines after a stop.
    lines?.close();
    child.stdout.resume();
  }

  const cancelPath = join(store.path(taskId), 'cancel.request');
  const cancelled = async () => {
    try { await access(cancelPath); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  };
  process.on('SIGTERM', () => stop('cancelled'));
  process.on('SIGINT', () => stop('cancelled'));

  const task = await store.locked(async () => {
    const task = await store.read(taskId);
    if (!active(task.status)) return;
    if (await cancelled() || requestedStatus) {
      task.status = 'cancelled';
      task.finishedAt = new Date().toISOString();
      await store.write(task);
      return;
    }
    task.workerPid = process.pid;
    task.status = 'running';
    task.startedAt = new Date().toISOString();
    await store.write(task);
    return task;
  });
  if (!task) return;

  // Some CLIs report the session ID only at the end. Keep their bounded
  // output in memory until the first attachment is confirmed. Never persist
  // a preview, tool payload or answer from an unidentified session.
  const beforeAttach = task.round === 1 && task.resumeSessionId ? { ...task } : undefined;
  let preview: InlinePreview | undefined;
  let exit: { code: number | null; error?: string } = { code: null };
  let timeout: NodeJS.Timeout | undefined;
  let poll: NodeJS.Timeout | undefined;
  let providerClosed = false;
  let executionStart: number | undefined;
  try {
    if (!requestedStatus) {
      if (task.readPaths) await (await import('./local-dialog.js')).verifyTargets(task.readPaths);
      const control = task.operation ? await sessionControlDriver(task, settings) : undefined;
      const base = control?.invocation ?? invocation(task, settings);
      const app = !control && task.appServer && task.provider === 'codex'
        ? await import('./providers/codex-app.js') : undefined;
      const driver = control ?? app?.createAppDriver(task, base, settings.stateDir)
        ?? (task.agyAcp && task.provider === 'antigravity'
          ? await (await import('./providers/agy-acp.js')).createAcpDriver(task, base, settings.stateDir) : undefined)
        ?? (task.provider === 'claude' && canPrompt(task.approvalMode)
          ? (await import('./providers/claude-review.js')).createReviewDriver(task, base) : undefined);
      const cli = driver?.invocation ?? base;
      const live = app && !task.privateTurn ? await import('./steer.js') : undefined;
      const command = task.nativeView ? nativeInvocation(task, cli) : cli;
      let policy = await modelPolicy.assertAllowed(task.provider, task.model, task);
      if (requestedStatus || await cancelled()) {
        stop('cancelled');
        await store.locked(async () => {
          task.status = 'cancelled';
          task.finishedAt = new Date().toISOString();
          await store.write(task);
        });
        return;
      }
      let policyCheckedAt = performance.now();
      executionStart = performance.now();
      const provider = spawn(command.command, command.args, {
        cwd: task.cwd, env: command.env, stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      child = provider;
      if (driver?.close) provider.once('close', driver.close);
      const resultPromise = new Promise<typeof exit>(resolve => {
        provider.once('error', error => resolve({ code: null, error: error.message }));
        provider.once('close', code => resolve({ code }));
      });
      provider.stdin.on('error', () => {}); // An early provider exit may close stdin first.
      if (driver?.keepInputOpen) provider.stdin.write(command.input);
      else provider.stdin.end(command.input);
      const harness = new Harness(task, cli);
      if (task.captureDetails) dirty = true;

      const consumeBytes = (chunk: Buffer) => {
        if (requestedStatus) return;
        outputBytes += chunk.length;
        if (outputBytes > MAX_STREAM_BYTES) stop('failed', 'Provider stream exceeded the 64 MiB limit.');
      };
      // Bound the line buffered by readline independently from the stream of discarded tool events.
      provider.stdout.on('data', (chunk: Buffer) => {
        consumeBytes(chunk);
        for (let start = 0; !requestedStatus && start < chunk.length;) {
          const end = chunk.indexOf(10, start);
          lineBytes += (end < 0 ? chunk.length : end) - start;
          if (lineBytes > MAX_EVENT_BYTES) { stop('failed', 'Provider event exceeded the 8 MiB limit.'); return; }
          if (end < 0) break;
          lineBytes = 0;
          start = end + 1;
        }
      });
      provider.stderr.on('data', (chunk: Buffer) => {
        consumeBytes(chunk);
        if (!requestedStatus && stderr.length < diagnosticLimit * 2) {
          stderr += chunk.toString('utf8', 0, diagnosticLimit * 2 - stderr.length);
        }
      });
      lines = createInterface({ input: provider.stdout, crlfDelay: Infinity });
      lines.on('line', line => {
        if (requestedStatus) return;
        const update = driver?.handle(line);
        const event = update?.event ?? parseEvent(task.provider, line);
        if (event.sessionId && (event.sessionId === task.excludedSessionId || (task.resumeSessionId && event.sessionId !== task.resumeSessionId)
          || (task.sessionId && event.sessionId !== task.sessionId))) {
          task.continuationError = 'session_mismatch';
          stop('failed', event.sessionId === task.excludedSessionId ? 'Provider reused the original session ID for an independent request.'
            : 'Provider returned a different session ID. The session change was rejected.');
          return;
        }
        if (event.model && event.model !== task.reportedModel) {
          task.reportedModel = event.model;
          dirty = true;
          try { modelPolicy.check(policy, task.provider, event.model, task); }
          catch (error) { stop('failed', (error as Error).message); return; }
        }
        if (task.firstEventMs === undefined && (event.sessionId || event.progress || event.result !== undefined || event.usageReports)) {
          task.firstEventMs = Math.round(performance.now() - executionStart!);
          dirty = true;
        }
        if (event.usageReports) {
          task.usageReports = event.usageReports;
          dirty = true;
        }
        if (event.tools?.length) {
          harness.record(event.tools, Math.round(performance.now() - executionStart!));
          if (task.captureDetails) dirty = true;
        }
        if (event.sessionId && event.sessionId !== task.sessionId) {
          task.sessionId = event.sessionId;
          dirty = true;
        }
        if (event.progress && event.progress !== task.progress) {
          task.progress = event.progress;
          dirty = true;
        }
        if (task.inlineView && !task.privateTurn && event.answerDelta) {
          preview ??= new InlinePreview(store.path(task.id));
          if (preview.add(task, event.answerDelta)) dirty = true;
        }
        if (event.result !== undefined && event.result !== task.result) {
          // Some CLIs mirror their diagnostic in both result and error.
          task.result = event.error === undefined ? event.result : redactText(event.result);
          dirty = true;
        }
        if (event.completed) turnCompleted = true;
        if (event.error) providerError = event.error;
        if (event.compaction?.trigger === 'manual' && task.operation === 'compact') {
          task.compaction = event.compaction;
          dirty = true;
        }
        // Model policy validation above must happen before sending the compact request.
        if (update?.send && !requestedStatus) {
          provider.stdin.write(update.send);
          if (task.operation) harness.trace.input += update.send;
        }
        if (update?.prepare && !requestedStatus) {
          const write = (line: string) => {
            if (!requestedStatus && !providerClosed && provider.stdin.writable) provider.stdin.write(line);
          };
          void update.prepare(write).then(async line => {
            if (!line || requestedStatus || providerClosed || await cancelled()) return;
            const current = await modelPolicy.assertAllowed(task.provider, task.model, task);
            if (task.reportedModel) modelPolicy.check(current, task.provider, task.reportedModel, task);
            write(line);
          }).catch(error => stop('failed', diagnostic(error)));
        }
        if (update?.ready && live && driver?.steer && !requestedStatus) {
          try {
            closeInput = live.listenForSteer(task, () => { dirty = true; }, async ({ source, prompt }, reply) => {
              const current = await modelPolicy.assertAllowed(task.provider, task.model, task);
              if (task.reportedModel) modelPolicy.check(current, task.provider, task.reportedModel, task);
              if (source === 'card') await store.checkControl(task.rootId);
              if (await cancelled() || requestedStatus || providerClosed || !provider.stdin.writable) return reply(false);
              const sender = source === 'user' ? 'user (direct)' : 'user via collaboration card (unverified)';
              provider.stdin.write(driver.steer!('Sender: ' + sender + '. Update the current turn. No extra permissions.\n\n' + prompt, reply));
            });
          } catch { /* No local IPC available. Keep the existing next-turn queue. */ }
        }
        if (update?.finish) {
          closeInput?.(); closeInput = undefined;
          provider.stdin.end();
        }
      });

      timeout = setTimeout(() => stop('timed_out', `Task exceeded ${task.timeoutSeconds} seconds.`), task.timeoutSeconds * 1000);
      let lastProgressWrite = -Infinity;
      poll = setInterval(() => {
        if (pendingPoll || requestedStatus) return;
        pendingPoll = (async () => {
          if (await cancelled()) stop('cancelled');
          if (requestedStatus) return;
          if (performance.now() - policyCheckedAt >= 1000) {
            policy = await modelPolicy.assertAllowed(task.provider, task.model, task);
            if (task.reportedModel) modelPolicy.check(policy, task.provider, task.reportedModel, task);
            policyCheckedAt = performance.now();
          }
          if (!dirty || requestedStatus || (beforeAttach && !task.sessionId) ||
              performance.now() - lastProgressWrite < (task.inlineView ? 450 : 1000)) return;
          dirty = false;
          // Only this live worker owns progress. Cancellation uses a separate marker, and
          // finalization waits for pendingPoll before acquiring the shared lock.
          if (preview) await preview.flush(task);
          await store.write(task);
          lastProgressWrite = performance.now();
        })().catch(error => stop('failed', (error as Error).message))
          .finally(() => { pendingPoll = undefined; });
      }, 250);
      exit = await resultPromise;
      task.executionMs = Math.round(performance.now() - executionStart);
      providerClosed = true;
      closeInput?.(); closeInput = undefined;
      clearTimeout(timeout);
      clearInterval(poll);
      await pendingPoll;
    }

    await store.locked(async () => {
      // A cancel request can arrive after the last poll, while the result is being saved.
      if (await cancelled() && !requestedStatus) requestedStatus = 'cancelled';
      // The group can still contain descendants after the CLI process has exited.
      if (requestedStatus) signalGroup('SIGKILL');
      if (beforeAttach && !task.sessionId) {
        beforeAttach.status = requestedStatus ?? 'failed';
        beforeAttach.finishedAt = new Date().toISOString();
        beforeAttach.executionMs = task.executionMs;
        beforeAttach.exitCode = exit.code;
        beforeAttach.continuationError = task.continuationError;
        if (beforeAttach.status !== 'cancelled') {
          beforeAttach.error = diagnostic(stopError ?? exit.error ?? 'Provider did not confirm the requested session ID.');
        }
        await store.write(beforeAttach);
        return;
      }
      if (task.operation === 'compact' && !requestedStatus && !providerError && exit.code === 0) {
        if (task.compaction?.trigger === 'manual') task.result = 'Native session compaction completed.';
        else providerError = `Native compaction was not confirmed${task.result ? ': ' + task.result.slice(0, 500) : '.'}`;
      }
      task.exitCode = exit.code;
      task.finishedAt = new Date().toISOString();
      if (!task.operation && exit.code === 0 && !providerError && !turnCompleted) {
        providerError = 'Provider exited without confirming turn completion; any returned text is partial.';
      }
      if (task.resumeSessionId && !task.sessionId && !providerError && !requestedStatus && exit.code === 0) {
        providerError = 'Provider did not confirm the requested session ID.';
      }
      task.status = requestedStatus ?? (exit.code === 0 && !providerError && task.result?.trim() ? 'completed' : 'failed');
      if (task.status === 'failed' || task.status === 'timed_out') {
        task.error = diagnostic(stopError ?? providerError ?? exit.error ?? (stderr.trim() || 'Provider returned no final answer.'));
      }
      task.progress = undefined;
      delete task.preview;
      delete task.previewLength;
      await store.write(task);
    });
  } finally {
    if (executionStart !== undefined && task.executionMs === undefined) task.executionMs = Math.round(performance.now() - executionStart);
    clearTimeout(timeout);
    clearInterval(poll);
    closeInput?.();
    clearTimeout(killTimer);
    lines?.close();
    if (!providerClosed) signalGroup('SIGKILL');
    await preview?.dispose();
  }
}

run(id).catch(async error => {
  const message = diagnostic(error);
  console.error(message);
  try {
    await store.locked(async () => {
      const task = await store.read(id);
      if (active(task.status)) {
        task.status = 'failed'; task.error = message;
        delete task.preview;
        delete task.previewLength;
        task.finishedAt = new Date().toISOString();
        await store.write(task);
      }
    });
  } catch (failure) {
    await appendFile(join(store.dir, 'worker-errors.log'), `${new Date().toISOString()} ${diagnostic(failure)}\n`, { mode: 0o600 }).catch(() => {});
  }
  process.exitCode = 1;
});
