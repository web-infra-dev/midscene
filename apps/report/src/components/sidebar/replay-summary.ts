import type { ExecutionTask } from '@midscene/core';

function isReplayStep(task: ExecutionTask): boolean {
  return task.type === 'Planning' && task.subType === 'Step';
}

export function isReplayHit(task: ExecutionTask): boolean {
  return isReplayStep(task) && task.hitBy?.from === 'Replay';
}

export function isFallbackPlan(task: ExecutionTask): boolean {
  return (
    task.type === 'Planning' &&
    task.subType === 'Plan' &&
    Boolean(task.param?.replayFallback)
  );
}

export function getReplaySummary(tasks: ExecutionTask[]) {
  const steps = tasks.filter(isReplayStep);
  const total: number = steps[0]?.param?.totalSteps;
  if (!Number.isInteger(total) || total < 1) return undefined;

  // A matched step can also fall back if its action fails.
  return {
    total,
    strategy: steps[0].param.fallbackStrategy as string | undefined,
    hits: steps.filter(isReplayHit).length,
    fallbackSteps: tasks
      .filter(isFallbackPlan)
      .map((plan) => plan.param.replayFallback.stepId as number),
  };
}
