import type { ExecutionTask } from '@midscene/core';

export function summarizeTaskUsage(usages: ExecutionTask['usages']) {
  const intents = new Set<string>();
  const models = new Set<string>();
  let prompt = 0;
  let cached = 0;
  let completion = 0;
  for (const { usage } of usages ?? []) {
    if (usage.intent) intents.add(usage.intent);
    const model = usage.model_name || usage.response_model_name;
    if (model) models.add(model);
    prompt += usage.prompt_tokens ?? 0;
    cached += usage.cached_input ?? 0;
    completion += usage.completion_tokens ?? 0;
  }
  return {
    intent: [...intents].join(', '),
    model: [...models].join(', '),
    prompt,
    cached,
    completion,
  };
}
