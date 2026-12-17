import type { AIUsageInfo } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { summarizeTaskUsage } from '../src/components/sidebar/task-usage';

it('sums tokens across calls and shows each model and intent once', () => {
  const main = {
    intent: 'locate',
    model_name: 'A',
    prompt_tokens: 100,
    completion_tokens: 20,
    cached_input: 50,
  } as AIUsageInfo;
  const summary = summarizeTaskUsage([
    { name: 'searchArea', usage: { ...main, model_name: 'B' } },
    { name: 'locate', usage: main },
    { usage: main },
  ]);
  expect(summary).toEqual({
    intent: 'locate',
    model: 'B, A',
    prompt: 300,
    cached: 150,
    completion: 60,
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
