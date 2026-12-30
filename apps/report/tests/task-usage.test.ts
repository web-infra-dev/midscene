import type { AIUsageInfo } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { summarizeTaskUsage } from '../src/components/sidebar/task-usage';

it('sums tokens across searchAreaUsage and main usage and shows each model and intent once', () => {
  const main = {
    intent: 'locate',
    model_name: 'A',
    prompt_tokens: 100,
    completion_tokens: 20,
    cached_input: 50,
  } as AIUsageInfo;
  const summary = summarizeTaskUsage({
    searchAreaUsage: { ...main, model_name: 'B' },
    usage: main,
  });
  expect(summary).toEqual({
    intent: 'locate',
    model: 'B, A',
    prompt: 200,
    cached: 100,
    completion: 40,
  });
});

it('does not show models or tokens for actions without model calls', () => {
  expect(summarizeTaskUsage(undefined)).toEqual({
    intent: '',
    model: '',
    prompt: 0,
    cached: 0,
    completion: 0,
  });
});
