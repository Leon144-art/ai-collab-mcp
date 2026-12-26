import type { ControlDriver } from '../session-controls.js';
import type { Invocation, Task } from '../types.js';
import { claudeTaskTools, parse } from './claude.js';
import { object, string } from './protocol.js';
import { reviewer, type Confirm } from './review.js';
import { ui } from '../locale.js';

export function createReviewDriver(task: Task, cli: Invocation, ask?: Confirm): ControlDriver {
  const review = reviewer(task, ask);
  const tools = new Set(claudeTaskTools(task));
  let started = false;
  return {
    invocation: { ...cli, input: JSON.stringify({ type: 'user', message: { role: 'user', content: cli.input } }) + '\n' },
    keepInputOpen: true,
    close: () => review.cancel(),
    handle(line) {
      let event;
      try { event = object(JSON.parse(line)); } catch { return { event: {} }; }
      if (!event) return { event: {} };
      if (event.type === 'system' && event.subtype === 'init') started = !!event.session_id;
      if (event.type === 'control_cancel_request') review.cancel(event.request_id);
      if (event.type === 'control_request') {
        const id = string(event.request_id);
        const request = object(event.request);
        const tool = string(request?.tool_name);
        const input = object(request?.input);
        const reply = (allow: boolean) => JSON.stringify({ type: 'control_response', response: {
          subtype: 'success', request_id: id, response: allow ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'Not approved.' },
        } }) + '\n';
        if (!started || !id || request?.subtype !== 'can_use_tool' || !tool || !tools.has(tool) || !input || input.dangerouslyDisableSandbox)
          return { event: {}, send: reply(false) };
        const text = ui('仅允许这一次工具调用', 'Allow this tool call once') + '\n' + tool + '\n' + JSON.stringify(input);
        return review.request(id, text, reply);
      }
      const finish = event.type === 'result';
      if (finish) { started = false; review.cancel(); }
      return { event: parse(event), finish };
    },
  };
}
