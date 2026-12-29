import type { ExecutionTask } from '@midscene/core';
import { expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  getReplaySummary,
  isFallbackPlan,
  isReplayHit,
} from './replay-summary';
import { ReplaySummaryTags } from './replay-summary-tags';

const step = (
  stepId: number,
  hit: boolean,
  fallbackStrategy = 'recover-step',
): ExecutionTask => ({
  taskId: String(stepId),
  executor: () => {},
  type: 'Planning',
  subType: 'Step',
  status: hit ? 'finished' : 'failed',
  param: { stepId, totalSteps: 3, fallbackStrategy },
  hitBy: hit ? { from: 'Replay', context: {} } : undefined,
});

const plan = (stepId?: number): ExecutionTask => ({
  taskId: 'plan',
  executor: () => {},
  type: 'Planning',
  subType: 'Plan',
  status: 'finished',
  param:
    stepId === undefined
      ? {}
      : {
          replayFallback: {
            stepId,
            reason: 'NOT_FOUND',
            actionState: 'not executed',
          },
        },
});

const failedAction = (subType: string): ExecutionTask => ({
  taskId: subType,
  type: 'Action Space',
  subType,
  status: 'failed',
  executor: () => {},
});

it('counts hits directly on steps, including those without Echo calls', () => {
  expect(
    getReplaySummary([step(1, true), step(2, true), step(3, true)]),
  ).toEqual({
    hits: 3,
    total: 3,
    strategy: 'recover-step',
    fallbackSteps: [],
  });
});

it('keeps the lightning on the hit and tags only the first recovery Plan', () => {
  const hit = step(2, true);
  const recovery = plan(2);
  const tasks = [
    step(1, true),
    hit,
    failedAction('Tap'),
    recovery,
    plan(),
    step(3, true),
  ];
  expect(getReplaySummary(tasks)).toMatchObject({
    hits: 3,
    total: 3,
    fallbackSteps: [2],
  });
  expect(isReplayHit(hit)).toBe(true);
  expect(tasks.filter(isFallbackPlan)).toEqual([recovery]);
});

it('counts an attempted fallback even if its first Plan fails', () => {
  const recovery = { ...plan(5), status: 'failed' as const };
  const tasks = [step(2, true), step(5, false), recovery];
  expect(getReplaySummary(tasks)).toMatchObject({
    hits: 1,
    total: 3,
    fallbackSteps: [5],
  });
  expect(tasks.filter(isReplayHit)).toEqual([tasks[0]]);
  expect(tasks.filter(isFallbackPlan)).toEqual([recovery]);
  expect(getReplaySummary([plan()])).toBeUndefined();
});

it('counts previous handoffs but not a blocked recovery', () => {
  const tasks = [
    step(1, false),
    plan(1),
    step(5, false),
    plan(5),
    step(9, true),
    failedAction('Input'),
    failedAction('Error'),
  ];
  expect(getReplaySummary(tasks)).toMatchObject({
    hits: 1,
    fallbackSteps: [1, 5],
  });
});

it('renders labels for recover-step, handoff-task, and none strategies', () => {
  for (const [strategy, label] of [
    ['recover-step', 'Recover Step'],
    ['handoff-task', 'Handoff Task'],
    ['none', 'No Fallback'],
  ] as const) {
    const summary = getReplaySummary([step(1, true, strategy)])!;
    const markup = renderToStaticMarkup(
      ReplaySummaryTags({ summary }) as JSX.Element,
    );
    expect(markup).toContain(label);
    expect(markup).toContain('1/3 Hits');
  }
});
