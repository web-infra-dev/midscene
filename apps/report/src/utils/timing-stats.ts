import type {
  ExecutionDump,
  ExecutionTask,
  GroupedActionDump,
} from '@midscene/core';

export type TimingCategoryKey = 'screenshot' | 'model' | 'action' | 'other';

export interface SlowestItemRef {
  label: string;
  durationMs: number;
  executionIndex?: number;
  task?: ExecutionTask;
}

export interface DurationDistribution {
  count: number;
  totalMs: number;
  share: number;
  avgMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  maxMs: number;
  slowestItem?: SlowestItemRef;
}

export interface TimingCategoryRow extends DurationDistribution {
  key: string;
  category: TimingCategoryKey;
  label: string;
  children?: TimingCategoryRow[];
}

export interface TimelineSegment {
  id: string;
  category: TimingCategoryKey;
  subKey: string;
  label: string;
  start: number;
  end: number;
  durationMs: number;
  executionIndex?: number;
  executionName?: string;
  task?: ExecutionTask;
  gapDetail?: {
    fromExecutionIndex: number;
    fromExecutionName: string;
    toExecutionIndex: number;
    toExecutionName: string;
  };
}

export interface TimelineAxisTick {
  ms: number;
  leftPct: number;
  label: string;
  isEnd?: boolean;
}

export interface ReportTimingBreakdown {
  wallTimeMs: number;
  wallTimeStart?: number;
  wallTimeEnd?: number;
  executionCount: number;
  taskCount: number;
  categories: TimingCategoryRow[];
  segments: TimelineSegment[];
}

interface SampleEntry {
  durationMs: number;
  label: string;
  executionIndex?: number;
  task?: ExecutionTask;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function validSpan(start: unknown, end: unknown): [number, number] | undefined {
  const s = finiteNumber(start);
  const e = finiteNumber(end);
  if (s === undefined || e === undefined || e < s) {
    return undefined;
  }
  return [s, e];
}

const NICE_AXIS_STEPS_MS = [
  100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000, 20_000, 30_000, 60_000,
  120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000,
];

export function formatAxisTick(ms: number): string {
  if (ms === 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

export function buildNiceTimelineTicks(wallTimeMs: number): TimelineAxisTick[] {
  if (wallTimeMs <= 0) return [];
  const step =
    NICE_AXIS_STEPS_MS.find((s) => wallTimeMs / s <= 6) ??
    NICE_AXIS_STEPS_MS[NICE_AXIS_STEPS_MS.length - 1];

  const ticks: TimelineAxisTick[] = [];

  for (let ms = 0; ms < wallTimeMs; ms += step) {
    const leftPct = (ms / wallTimeMs) * 100;
    // Avoid colliding with the right-edge total label
    if (ms > 0 && leftPct > 90) break;
    ticks.push({ ms, leftPct, label: formatAxisTick(ms) });
  }

  ticks.push({
    ms: wallTimeMs,
    leftPct: 100,
    label: formatAxisTick(wallTimeMs),
    isEnd: true,
  });

  return ticks;
}

export function computePercentile(sortedValues: number[], p: number): number {
  const n = sortedValues.length;
  if (n === 0) return 0;
  if (n === 1) return sortedValues[0];
  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedValues[lo];
  return Math.round(
    sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (pos - lo),
  );
}

export function computeDistribution(
  samples: SampleEntry[],
  wallTimeMs: number,
  totalOverrideMs?: number,
): DurationDistribution {
  const count = samples.length;
  if (count === 0) {
    const totalMs = totalOverrideMs ?? 0;
    return {
      count: 0,
      totalMs,
      share: wallTimeMs > 0 ? totalMs / wallTimeMs : 0,
      avgMs: 0,
      p50Ms: 0,
      p90Ms: 0,
      p95Ms: 0,
      maxMs: 0,
    };
  }

  const durations = samples.map((s) => s.durationMs).sort((a, b) => a - b);
  const sumMs = durations.reduce((acc, v) => acc + v, 0);
  const totalMs = totalOverrideMs ?? sumMs;

  let slowest = samples[0];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].durationMs > slowest.durationMs) {
      slowest = samples[i];
    }
  }

  return {
    count,
    totalMs,
    share: wallTimeMs > 0 ? totalMs / wallTimeMs : 0,
    avgMs: Math.round(sumMs / count),
    p50Ms: computePercentile(durations, 0.5),
    p90Ms: computePercentile(durations, 0.9),
    p95Ms: computePercentile(durations, 0.95),
    maxMs: slowest.durationMs,
    slowestItem: {
      label: slowest.label,
      durationMs: slowest.durationMs,
      executionIndex: slowest.executionIndex,
      task: slowest.task,
    },
  };
}

function getModelSubCategory(task: ExecutionTask): {
  key: string;
  label: string;
} {
  if (task.type === 'Planning') {
    if (task.subType === 'Plan') {
      return { key: 'model:plan', label: 'Plan' };
    }
    if (task.subType === 'Locate') {
      return { key: 'model:locate', label: 'Locate' };
    }
    return {
      key: `model:planning:${task.subType || 'other'}`,
      label: task.subType ? `Planning / ${task.subType}` : 'Planning',
    };
  }
  if (task.type === 'Insight') {
    return { key: 'model:insight', label: 'Insight' };
  }
  return {
    key: `model:${task.type.toLowerCase()}`,
    label: task.subType || task.type,
  };
}

function taskDisplayLabel(task: ExecutionTask, executionName: string): string {
  const parts = [task.type, task.subType].filter(Boolean).join(' / ');
  return executionName ? `${parts} (${executionName})` : parts;
}

export function collectReportTimingBreakdown(
  dump: Pick<GroupedActionDump, 'executions'> | null | undefined,
): ReportTimingBreakdown {
  if (
    !dump ||
    !Array.isArray(dump.executions) ||
    dump.executions.length === 0
  ) {
    return {
      wallTimeMs: 0,
      executionCount: 0,
      taskCount: 0,
      categories: [],
      segments: [],
    };
  }

  let wallTimeStart: number | undefined;
  let wallTimeEnd: number | undefined;
  let taskCount = 0;

  const modelSubSamples = new Map<
    string,
    { label: string; samples: SampleEntry[] }
  >();
  const modelAllSamples: SampleEntry[] = [];

  const actionSubSamples: Record<
    'beforeHook' | 'callAction' | 'afterHook',
    SampleEntry[]
  > = {
    beforeHook: [],
    callAction: [],
    afterHook: [],
  };
  const actionTaskSamples: SampleEntry[] = [];

  const screenshotSubSamples: Record<
    'getUiContext' | 'afterCalling',
    SampleEntry[]
  > = {
    getUiContext: [],
    afterCalling: [],
  };
  const screenshotAllSamples: SampleEntry[] = [];

  const idleSamples: SampleEntry[] = [];
  const otherSamples: SampleEntry[] = [];

  const segments: TimelineSegment[] = [];

  let prevExecEnd: number | undefined;
  let prevExecIndex = -1;
  let prevExecName = '';
  let segmentSeq = 0;

  const nextSegId = () => `seg-${segmentSeq++}`;

  const pushModelSample = (
    sub: { key: string; label: string },
    entry: SampleEntry,
  ) => {
    let bucket = modelSubSamples.get(sub.key);
    if (!bucket) {
      bucket = { label: sub.label, samples: [] };
      modelSubSamples.set(sub.key, bucket);
    }
    bucket.samples.push(entry);
    modelAllSamples.push(entry);
  };

  const getExecutionBounds = (
    execution: ExecutionDump,
  ): { start?: number; end?: number } => {
    let start: number | undefined;
    let end: number | undefined;
    for (const task of execution.tasks) {
      const s = finiteNumber(task.timing?.start);
      const e = finiteNumber(task.timing?.end);
      if (s !== undefined) {
        start = start === undefined ? s : Math.min(start, s);
      }
      if (e !== undefined) {
        end = end === undefined ? e : Math.max(end, e);
      }
    }
    return { start, end };
  };

  dump.executions.forEach((execution, executionIndex) => {
    const execName = execution.name || `Step ${executionIndex + 1}`;
    const { start: execStart, end: execEnd } = getExecutionBounds(execution);

    if (execStart !== undefined) {
      wallTimeStart =
        wallTimeStart === undefined
          ? execStart
          : Math.min(wallTimeStart, execStart);
    }
    if (execEnd !== undefined) {
      wallTimeEnd =
        wallTimeEnd === undefined ? execEnd : Math.max(wallTimeEnd, execEnd);
    }

    if (
      prevExecEnd !== undefined &&
      execStart !== undefined &&
      execStart > prevExecEnd
    ) {
      const gapBeforeMs = execStart - prevExecEnd;
      const gapLabel = `#${prevExecIndex + 1} → #${executionIndex + 1}`;
      const targetTask = execution.tasks[0];
      idleSamples.push({
        durationMs: gapBeforeMs,
        label: gapLabel,
        executionIndex,
        task: targetTask,
      });
      segments.push({
        id: nextSegId(),
        category: 'other',
        subKey: 'other:externalIdle',
        label: `External Idle (${gapLabel})`,
        start: prevExecEnd,
        end: execStart,
        durationMs: gapBeforeMs,
        executionIndex,
        executionName: execName,
        task: targetTask,
        gapDetail: {
          fromExecutionIndex: prevExecIndex,
          fromExecutionName: prevExecName,
          toExecutionIndex: executionIndex,
          toExecutionName: execName,
        },
      });
    }

    let prevTaskEnd: number | undefined;

    for (const task of execution.tasks) {
      taskCount += 1;
      const timing = task.timing;
      if (!timing) continue;

      const taskStart = finiteNumber(timing.start);
      const taskEnd = finiteNumber(timing.end);

      // Intra-execution gap between consecutive tasks
      if (
        prevTaskEnd !== undefined &&
        taskStart !== undefined &&
        taskStart > prevTaskEnd
      ) {
        const intraGap = taskStart - prevTaskEnd;
        otherSamples.push({
          durationMs: intraGap,
          label: `Task gap (${execName})`,
          executionIndex,
          task,
        });
      }
      if (taskEnd !== undefined) {
        prevTaskEnd = taskEnd;
      }

      const displayLabel = taskDisplayLabel(task, execName);
      let accountedMs = 0;

      // 1. Pre-task UI context / screenshot
      const uiCtxSpan = validSpan(
        timing.getUiContextStart,
        timing.getUiContextEnd,
      );
      if (uiCtxSpan) {
        const dur = uiCtxSpan[1] - uiCtxSpan[0];
        accountedMs += dur;
        const entry: SampleEntry = {
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        };
        screenshotSubSamples.getUiContext.push(entry);
        screenshotAllSamples.push(entry);
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'screenshot',
            subKey: 'screenshot:getUiContext',
            label: 'getUiContext',
            start: uiCtxSpan[0],
            end: uiCtxSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      // 2. Model call (callAiStart -> callAiEnd)
      const aiSpan = validSpan(timing.callAiStart, timing.callAiEnd);
      if (aiSpan) {
        const dur = aiSpan[1] - aiSpan[0];
        accountedMs += dur;
        const sub = getModelSubCategory(task);
        pushModelSample(sub, {
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        });
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'model',
            subKey: sub.key,
            label: `Model · ${sub.label}`,
            start: aiSpan[0],
            end: aiSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      // 3. Action stages (beforeInvokeActionHook, callAction, afterInvokeActionHook)
      const beforeSpan = validSpan(
        timing.beforeInvokeActionHookStart,
        timing.beforeInvokeActionHookEnd,
      );
      const callActionSpan = validSpan(
        timing.callActionStart,
        timing.callActionEnd,
      );
      const afterSpan = validSpan(
        timing.afterInvokeActionHookStart,
        timing.afterInvokeActionHookEnd,
      );

      let taskActionTotal = 0;
      if (beforeSpan) {
        const dur = beforeSpan[1] - beforeSpan[0];
        accountedMs += dur;
        taskActionTotal += dur;
        actionSubSamples.beforeHook.push({
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        });
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'action',
            subKey: 'action:beforeHook',
            label: 'Pre-action Wait',
            start: beforeSpan[0],
            end: beforeSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      if (callActionSpan) {
        const dur = callActionSpan[1] - callActionSpan[0];
        accountedMs += dur;
        taskActionTotal += dur;
        actionSubSamples.callAction.push({
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        });
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'action',
            subKey: 'action:callAction',
            label: task.subType ? `Action · ${task.subType}` : 'Execute Action',
            start: callActionSpan[0],
            end: callActionSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      if (afterSpan) {
        const dur = afterSpan[1] - afterSpan[0];
        accountedMs += dur;
        taskActionTotal += dur;
        actionSubSamples.afterHook.push({
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        });
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'action',
            subKey: 'action:afterHook',
            label: 'Post-action Wait',
            start: afterSpan[0],
            end: afterSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      if (beforeSpan || callActionSpan || afterSpan) {
        actionTaskSamples.push({
          durationMs: taskActionTotal,
          label: displayLabel,
          executionIndex,
          task,
        });
      }

      // 4. Post-task snapshot
      const afterSnapSpan = validSpan(
        timing.captureAfterCallingSnapshotStart,
        timing.captureAfterCallingSnapshotEnd,
      );
      if (afterSnapSpan) {
        const dur = afterSnapSpan[1] - afterSnapSpan[0];
        accountedMs += dur;
        const entry: SampleEntry = {
          durationMs: dur,
          label: displayLabel,
          executionIndex,
          task,
        };
        screenshotSubSamples.afterCalling.push(entry);
        screenshotAllSamples.push(entry);
        if (dur > 0) {
          segments.push({
            id: nextSegId(),
            category: 'screenshot',
            subKey: 'screenshot:afterCalling',
            label: 'after-calling snapshot',
            start: afterSnapSpan[0],
            end: afterSnapSpan[1],
            durationMs: dur,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }

      // 5. Remaining unaccounted time inside this task
      const taskTotal =
        finiteNumber(timing.cost) ??
        (taskStart !== undefined &&
        taskEnd !== undefined &&
        taskEnd >= taskStart
          ? taskEnd - taskStart
          : 0);
      const unaccounted = Math.max(0, taskTotal - accountedMs);
      if (unaccounted > 0) {
        otherSamples.push({
          durationMs: unaccounted,
          label: displayLabel,
          executionIndex,
          task,
        });
        // If no known sub-spans were recorded at all, emit a single 'other' segment
        if (
          accountedMs === 0 &&
          taskStart !== undefined &&
          taskEnd !== undefined &&
          taskEnd > taskStart
        ) {
          segments.push({
            id: nextSegId(),
            category: 'other',
            subKey: 'other:task',
            label: displayLabel,
            start: taskStart,
            end: taskEnd,
            durationMs: taskEnd - taskStart,
            executionIndex,
            executionName: execName,
            task,
          });
        }
      }
    }

    if (execEnd !== undefined) {
      prevExecEnd = execEnd;
      prevExecIndex = executionIndex;
      prevExecName = execName;
    }
  });

  const wallTimeMs =
    wallTimeStart !== undefined &&
    wallTimeEnd !== undefined &&
    wallTimeEnd >= wallTimeStart
      ? wallTimeEnd - wallTimeStart
      : 0;

  // Build ordered category rows
  const modelChildren: TimingCategoryRow[] = Array.from(
    modelSubSamples.entries(),
  )
    .map(([key, { label, samples }]) => ({
      key,
      category: 'model' as const,
      label,
      ...computeDistribution(samples, wallTimeMs),
    }))
    .sort((a, b) => b.totalMs - a.totalMs);

  const actionChildren: TimingCategoryRow[] = [
    {
      key: 'action:callAction',
      category: 'action' as const,
      label: 'Execute Action',
      ...computeDistribution(actionSubSamples.callAction, wallTimeMs),
    },
    {
      key: 'action:beforeHook',
      category: 'action' as const,
      label: 'Pre-action Wait',
      ...computeDistribution(actionSubSamples.beforeHook, wallTimeMs),
    },
    {
      key: 'action:afterHook',
      category: 'action' as const,
      label: 'Post-action Wait',
      ...computeDistribution(actionSubSamples.afterHook, wallTimeMs),
    },
  ].filter((row) => row.count > 0);

  const screenshotChildren: TimingCategoryRow[] = [
    {
      key: 'screenshot:getUiContext',
      category: 'screenshot' as const,
      label: 'getUiContext (pre)',
      ...computeDistribution(screenshotSubSamples.getUiContext, wallTimeMs),
    },
    {
      key: 'screenshot:afterCalling',
      category: 'screenshot' as const,
      label: 'after-calling snapshot (post)',
      ...computeDistribution(screenshotSubSamples.afterCalling, wallTimeMs),
    },
  ].filter((row) => row.count > 0);

  const otherChildren: TimingCategoryRow[] = [
    {
      key: 'other:externalIdle',
      category: 'other' as const,
      label: 'External Idle (between steps)',
      ...computeDistribution(idleSamples, wallTimeMs),
    },
    {
      key: 'other:framework',
      category: 'other' as const,
      label: 'Framework Overhead',
      ...computeDistribution(otherSamples, wallTimeMs),
    },
  ].filter((row) => row.count > 0);

  const combinedOtherSamples = [...idleSamples, ...otherSamples];

  const categories: TimingCategoryRow[] = [
    {
      key: 'screenshot',
      category: 'screenshot',
      label: 'Screenshot & UI Context',
      ...computeDistribution(screenshotAllSamples, wallTimeMs),
      children: screenshotChildren,
    },
    {
      key: 'model',
      category: 'model',
      label: 'Model Calls',
      ...computeDistribution(modelAllSamples, wallTimeMs),
      children: modelChildren,
    },
    {
      key: 'action',
      category: 'action',
      label: 'Action & Wait',
      ...computeDistribution(actionTaskSamples, wallTimeMs),
      children: actionChildren,
    },
    {
      key: 'other',
      category: 'other',
      label: 'Idle & Other',
      ...computeDistribution(combinedOtherSamples, wallTimeMs),
      children: otherChildren,
    },
  ];

  segments.sort((a, b) => a.start - b.start);

  return {
    wallTimeMs,
    wallTimeStart,
    wallTimeEnd,
    executionCount: dump.executions.length,
    taskCount,
    categories,
    segments,
  };
}
