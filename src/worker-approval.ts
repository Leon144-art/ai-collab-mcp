import { randomUUID } from 'node:crypto';
import type { Confirm } from './providers/review.js';

export const askCard: Confirm = async (_task, text, signal) => {
  if (!process.connected || !process.send || signal.aborted) return false;
  const id = randomUUID();
  return new Promise<boolean>(resolve => {
    function finish(ok = false) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      process.off('disconnect', finish);
      process.off('message', receive);
      resolve(ok);
    }
    function cancel() {
      finish();
      if (process.connected) process.send?.({ id, cancel: true }, () => {});
    }
    function receive(value: unknown) {
      const message = value as { id?: string; ok?: boolean };
      if (message?.id === id) finish(message.ok === true);
    }
    const timer = setTimeout(cancel, 95_000);
    signal.addEventListener('abort', cancel, { once: true });
    process.once('disconnect', finish);
    process.on('message', receive);
    process.send!({ id, text }, error => { if (error) finish(); });
  });
};
