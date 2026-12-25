import { fileURLToPath } from 'node:url';
import { assertNativeView } from './platforms.js';
import type { Invocation, Task } from './types.js';

// Only native turns start a separate driver. It owns the UI and speaks the
// provider's existing event protocol back to the normal worker.
export type NativeRequest = Pick<Invocation, 'command' | 'args' | 'input'> & Pick<Task, 'access' | 'contextMode' | 'capabilities'> & {
  rootId: string;
  resumeSessionId?: string;
  model?: string;
};

export function nativeInvocation(task: Task, command: Invocation): Invocation {
  assertNativeView(task.provider);
  const request: NativeRequest = {
    rootId: task.rootId, model: task.model, resumeSessionId: task.resumeSessionId,
    access: task.access, contextMode: task.contextMode, capabilities: task.capabilities,
    command: command.command, args: command.args, input: command.input,
  };
  const driver = fileURLToPath(new URL(`./providers/${task.provider}-native.js`, import.meta.url));
  const env = {
    ...command.env,
    AI_COLLAB_STATE_DIR: process.env.AI_COLLAB_STATE_DIR,
    AI_COLLAB_MODEL_POLICY_FILE: process.env.AI_COLLAB_MODEL_POLICY_FILE,
  };
  return { command: process.execPath, args: [driver], env, input: JSON.stringify(request) };
}
