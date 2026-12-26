// Inlined in the user editors. Nothing leaves the page until finish() commits.
function createSendGrace({ input, submit, target, refresh, send, changed, prefix = '' }) {
  const bar = document.getElementById(prefix + 'send-grace');
  const countdown = document.getElementById(prefix + 'send-delay');
  const undo = document.getElementById(prefix + 'send-undo');
  const now = document.getElementById(prefix + 'send-now');
  let waiting;

  function reset() {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    waiting = undefined;
    bar.hidden = true;
  }
  function cancel(focus = false) {
    if (!waiting) return;
    reset();
    refresh();
    if (focus) input.focus();
  }
  function matches(job) {
    return job.text === input.value && job.target === target();
  }
  // Called after the editor recomputes eligibility, including on streaming updates.
  function update() {
    if (!waiting) return;
    if (submit.disabled || !matches(waiting)) {
      reset();
      changed();
    } else submit.disabled = true;
  }
  function finish(job) {
    if (!job || job !== waiting) return;
    cancel(); // Restore normal controls and revalidate before dispatch.
    if (submit.disabled || !matches(job)) { changed(); return; }
    send();
  }
  function start() {
    if (waiting || submit.disabled || !input.value.trim()) return;
    const address = target();
    if (!address) return;
    const job = waiting = { text:input.value, target:address };
    const deadline = performance.now() + 5000;
    submit.disabled = true;
    bar.hidden = false;
    function tick() {
      if (job !== waiting) return;
      const left = deadline - performance.now();
      if (left <= 0) { finish(job); return; }
      const seconds = Math.ceil(left / 1000);
      countdown.textContent = ui(`${seconds} 秒后发送`, `Sending in ${seconds}s`);
      job.timer = setTimeout(tick, Math.ceil(left - (seconds - 1) * 1000));
    }
    tick();
  }
  undo.onclick = e => { if (e.isTrusted) cancel(true); };
  now.onclick = e => { if (e.isTrusted) finish(waiting); };
  input.addEventListener('input', () => cancel(), true);
  input.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
  document.addEventListener('keydown', e => {
    if (!e.isTrusted || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    if (e.key === 'Escape' && waiting) {
      e.preventDefault();
      cancel(true);
    } else if (e.target === input && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat && !submit.disabled) submit.onclick?.(e);
    }
  });
  addEventListener('pagehide', () => cancel());
  return { start, cancel, reset, update };
}
