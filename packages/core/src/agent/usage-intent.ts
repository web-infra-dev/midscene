import type { AIUsageInfo, ExecutionTask } from '@/types';
import type { TIntent } from '@midscene/shared/env';
import { getDebug } from '@midscene/shared/logger';

const warnUsageIntent = getDebug('agent:usage-intent', { console: true });

export function recordTaskUsage(
  task: ExecutionTask,
  usage: AIUsageInfo | undefined,
  intent: TIntent,
  name?: string,
): void {
  if (!usage) {
    return;
  }

  if (usage.intent) {
    warnUsageIntent(
      `intent is already set to "${usage.intent}", skipping overwrite to "${intent}"`,
    );
  } else {
    usage = { ...usage, intent };
  }
  task.usages ??= [];
  task.usages.push({ name, usage });
}
