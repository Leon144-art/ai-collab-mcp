import { z } from 'zod';
import { continuationBlock, type Manager, startSchema } from './manager.js';
import { platformDescription } from './platforms.js';
import { describeSessionControl } from './session-controls.js';
import type { Task } from './types.js';

export const selection = z.strictObject({
  model: startSchema.shape.model, effort: startSchema.shape.effort,
  access: z.enum(['read-only','workspace-write']), sessionPolicy: z.enum(['resumable','single-use']),
  capabilities: startSchema.shape.capabilities.default([]),
});

// Listing actions reads only the local policy and adapter declarations. Native
// level discovery runs separately, after an explicit model selection.
export async function sessionOptions(manager: Manager, task: Task) {
  const platform = platformDescription(task.provider);
  const compact = describeSessionControl(task.provider);
  const targets = await manager.targets(task.provider);
  const models = targets.targets?.[0]?.allowed ?? [];
  const reason = continuationBlock(task) ?? (task.privateTurn && !task.sharedAgain ? 'private_context'
    : task.notice ? 'pending_notice' : !task.model || !models.includes(task.model) ? 'model_access_denied'
    : !compact.context_modes?.includes(task.contextMode) ? 'unsupported_context' : null);
  return {
    models, singleUse: platform.sessions.single_use !== 'not_integrated',
    boundary: platform.file_read_boundary, error: targets.error,
    compact: { available: !reason, reason, focus: !!compact.options?.focus },
  };
}
