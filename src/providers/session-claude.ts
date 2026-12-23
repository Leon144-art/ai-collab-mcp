import type { Settings, Task } from '../types.js';
import type { ControlDriver } from '../session-controls.js';
import { invocation, parseEvent } from './index.js';

export function createDriver(task: Task, settings: Settings): ControlDriver {
  const command = invocation({ ...task, contextMode: 'clean', capabilities: [], shellNetworkDomains: [] }, settings);
  command.args = command.args.filter(arg => arg !== '--disable-slash-commands');
  command.args[command.args.indexOf('--tools') + 1] = '';
  command.args[command.args.indexOf('--permission-mode') + 1] = 'dontAsk';
  command.input = '/compact' + (task.controlOptions?.focus ? ` ${task.controlOptions.focus}` : '');
  return { invocation: command, keepInputOpen: false, handle: line => ({ event: parseEvent('claude', line) }) };
}
