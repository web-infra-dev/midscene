import type { ExecutionTask } from '@midscene/core';
import { expect, it } from '@rstest/core';
import {
  getReplaySummary,
  isFallbackStep,
  isReplayHit,
} from './replay-summary';

const step = (
  stepId: number,
  hit: boolean,
  fallback?: string,
): ExecutionTask => ({
  taskId: String(stepId),
  executor: () => {},
  type: 'Planning',
  subType: 'Step',
  status: 'finished',
  param: { stepId, totalSteps: 3, fallbackStrategy: 'path-first' },
  hitBy: hit ? { from: 'Replay', context: {} } : undefined,
  output: { fallback },
});

it('counts hits directly on steps, including those without Echo calls', () => {
  expect(
    getReplaySummary([step(1, true), step(2, true), step(3, true)]),
  ).toEqual({
    hits: 3,
    total: 3,
    strategy: 'path-first',
    fallbackSteps: [],
  });
});

it('counts a matched step and its AI recovery independently', () => {
  const recovered = step(2, true, 'ACTION_FAILED');
  const failed: ExecutionTask = {
    taskId: 'tap',
    type: 'Action Space',
    subType: 'Tap',
    status: 'failed',
    executor: () => {},
  };
  const tasks = [step(1, true), recovered, failed, step(3, true)];
  expect(getReplaySummary(tasks)).toMatchObject({
    hits: 3,
    total: 3,
    fallbackSteps: [2],
  });
  expect(isReplayHit(recovered)).toBe(true);
  expect(isFallbackStep(recovered)).toBe(true);
});

it('keeps unattempted steps in the denominator and excludes AI tasks', () => {
  const miss = step(5, false, 'NOT_FOUND');
  const plan = { ...step(6, false), subType: 'Plan' };
  const tasks = [step(2, true), miss, plan];
  expect(getReplaySummary(tasks)).toMatchObject({
    hits: 1,
    total: 3,
    fallbackSteps: [5],
  });
  expect(tasks.filter(isReplayHit)).toEqual([tasks[0]]);
  expect(tasks.filter(isFallbackStep)).toEqual([miss]);
  expect(getReplaySummary([plan])).toBeUndefined();
});

it('keeps the hit when an action fails and the fallback limit blocks recovery', () => {
  const blocked = step(9, true);
  blocked.status = 'failed';
  expect(
    getReplaySummary([
      step(1, false, 'NOT_FOUND'),
      step(5, false, 'AMBIGUOUS'),
      blocked,
    ]),
  ).toMatchObject({ hits: 1, fallbackSteps: [1, 5] });
});
