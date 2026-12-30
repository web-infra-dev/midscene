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
  /** Sum of all category durations; exceeds wallTimeMs when calls overlap concurrently. */
  cumulativeTotalMs: number;
  hasOverlap: boolean;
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

function mergeIntervals(
  intervals: Array<[number, number]>,
): Array<[number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

function subtractIntervals(
  range: [number, number],
  covered: Array<[number, number]>,
): Array<[number, number]> {
  const [rangeStart, rangeEnd] = range;
  if (rangeEnd <= rangeStart) return [];
  const clamped: Array<[number, number]> = [];
  for (const [s, e] of covered) {
    const cs = Math.max(rangeStart, s);
    const ce = Math.min(rangeEnd, e);
    if (ce > cs) {
      clamped.push([cs, ce]);
    }
  }
  if (clamped.length === 0) return [[rangeStart, rangeEnd]];
  const merged = mergeIntervals(clamped);
  const gaps: Array<[number, number]> = [];
  let cursor = rangeStart;
  for (const [s, e] of merged) {
    if (s > cursor) {
      gaps.push([cursor, s]);
    }
    cursor = Math.max(cursor, e);
  }
  if (cursor < rangeEnd) {
    gaps.push([cursor, rangeEnd]);
  }
  return gaps;
}

/**
 * Resolves a stage [start, end] span. When a stage started but failed/aborted
 * before recording its own end timestamp, truncates it to the next recorded
 * boundary (subsequent stage start or task end) so failed work isn't misfiled
 * as framework overhead.
 */
function resolveStageSpan(
  startVal: unknown,
  endVal: unknown,
  fallbackEnd: number | undefined,
): [number, number] | undefined {
  const s = finiteNumber(startVal);
  if (s === undefined) return undefined;
  const e = finiteNumber(endVal);
  if (e !== undefined) {
    return e >= s ? [s, e] : undefined;
  }
  if (fallbackEnd !== undefined && fallbackEnd >= s) {
    return [s, fallbackEnd];
  }
  return undefined;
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
  shareDenominatorMs: number,
  totalOverrideMs?: number,
): DurationDistribution {
  const count = samples.length;
  if (count === 0) {
    const totalMs = totalOverrideMs ?? 0;
    return {
      count: 0,
      totalMs,
      share: shareDenominatorMs > 0 ? totalMs / shareDenominatorMs : 0,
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
    share: shareDenominatorMs > 0 ? totalMs / shareDenominatorMs : 0,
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

function getExecutionBounds(execution: ExecutionDump): {
  start?: number;
  end?: number;
} {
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
      cumulativeTotalMs: 0,
      hasOverlap: false,
      executionCount: 0,
      taskCount: 0,
      categories: [],
      segments: [],
    };
  }

  let wallTimeStart: number | undefined;
  let wallTimeEnd: number | undefined;
  let taskCount = 0;
  let hasOverlap = false;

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

  // Precompute execution bounds and sort chronologically while preserving original indices
  const indexedExecutions = dump.executions.map((execution, originalIndex) => {
    const { start, end } = getExecutionBounds(execution);
    return {
      execution,
      originalIndex,
      name: execution.name || `Step ${originalIndex + 1}`,
      start,
      end,
    };
  });

  const sortedExecutions = [...indexedExecutions].sort((a, b) => {
    if (a.start === undefined && b.start === undefined) {
      return a.originalIndex - b.originalIndex;
    }
    if (a.start === undefined) return 1;
    if (b.start === undefined) return -1;
    if (a.start !== b.start) return a.start - b.start;
    const aEnd = a.end ?? a.start;
    const bEnd = b.end ?? b.start;
    if (aEnd !== bEnd) return aEnd - bEnd;
    return a.originalIndex - b.originalIndex;
  });

  let mergedExecEnd: number | undefined;
  let mergedExecEndRef: (typeof indexedExecutions)[number] | undefined;

  for (const item of sortedExecutions) {
    const {
      execution,
      originalIndex: executionIndex,
      name: execName,
      start: execStart,
      end: execEnd,
    } = item;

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

    // External idle gap between chronologically merged execution intervals
    if (mergedExecEnd !== undefined && execStart !== undefined) {
      if (execStart > mergedExecEnd && mergedExecEndRef) {
        const gapMs = execStart - mergedExecEnd;
        const gapLabel = `#${mergedExecEndRef.originalIndex + 1} → #${executionIndex + 1}`;
        const targetTask = execution.tasks[0];
        idleSamples.push({
          durationMs: gapMs,
          label: gapLabel,
          executionIndex,
          task: targetTask,
        });
        segments.push({
          id: nextSegId(),
          category: 'other',
          subKey: 'other:externalIdle',
          label: `External Idle (${gapLabel})`,
          start: mergedExecEnd,
          end: execStart,
          durationMs: gapMs,
          executionIndex,
          executionName: execName,
          task: targetTask,
          gapDetail: {
            fromExecutionIndex: mergedExecEndRef.originalIndex,
            fromExecutionName: mergedExecEndRef.name,
            toExecutionIndex: executionIndex,
            toExecutionName: execName,
          },
        });
      } else if (execStart < mergedExecEnd) {
        hasOverlap = true;
      }
    }

    if (
      execEnd !== undefined &&
      (mergedExecEnd === undefined || execEnd > mergedExecEnd)
    ) {
      mergedExecEnd = execEnd;
      mergedExecEndRef = item;
    }

    // Sort tasks within this execution chronologically for intra-execution gaps
    const sortedTasks = execution.tasks
      .map((task, idx) => ({
        task,
        idx,
        start: finiteNumber(task.timing?.start),
      }))
      .sort((a, b) => {
        if (a.start === undefined && b.start === undefined)
          return a.idx - b.idx;
        if (a.start === undefined) return 1;
        if (b.start === undefined) return -1;
        return a.start - b.start || a.idx - b.idx;
      });

    let mergedTaskEnd: number | undefined;

    for (const { task } of sortedTasks) {
      taskCount += 1;
      const timing = task.timing;
      if (!timing) continue;

      const taskStart = finiteNumber(timing.start);
      const taskEnd = finiteNumber(timing.end);

      // Intra-execution gap between consecutive tasks
      if (mergedTaskEnd !== undefined && taskStart !== undefined) {
        if (taskStart > mergedTaskEnd) {
          const intraGap = taskStart - mergedTaskEnd;
          otherSamples.push({
            durationMs: intraGap,
            label: `Task gap (${execName})`,
            executionIndex,
            task,
          });
          segments.push({
            id: nextSegId(),
            category: 'other',
            subKey: 'other:framework',
            label: 'Framework Overhead',
            start: mergedTaskEnd,
            end: taskStart,
            durationMs: intraGap,
            executionIndex,
            executionName: execName,
            task,
          });
        } else if (taskStart < mergedTaskEnd) {
          hasOverlap = true;
        }
      }
      if (
        taskEnd !== undefined &&
        (mergedTaskEnd === undefined || taskEnd > mergedTaskEnd)
      ) {
        mergedTaskEnd = taskEnd;
      }

      const displayLabel = taskDisplayLabel(task, execName);

      // Compute next-boundary fallback for unclosed/failed stages
      const stageStarts = [
        finiteNumber(timing.getUiContextStart),
        finiteNumber(timing.callAiStart),
        finiteNumber(timing.beforeInvokeActionHookStart),
        finiteNumber(timing.callActionStart),
        finiteNumber(timing.afterInvokeActionHookStart),
        finiteNumber(timing.captureAfterCallingSnapshotStart),
      ];
      const nextBoundaryAfter = (stageIdx: number): number | undefined => {
        for (let i = stageIdx + 1; i < stageStarts.length; i++) {
          if (stageStarts[i] !== undefined) return stageStarts[i];
        }
        return taskEnd;
      };

      const knownSpans: Array<[number, number]> = [];
      let accountedMs = 0;

      // 1. Pre-task UI context / screenshot
      const uiCtxSpan = resolveStageSpan(
        timing.getUiContextStart,
        timing.getUiContextEnd,
        nextBoundaryAfter(0),
      );
      if (uiCtxSpan) {
        knownSpans.push(uiCtxSpan);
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
      const aiSpan = resolveStageSpan(
        timing.callAiStart,
        timing.callAiEnd,
        nextBoundaryAfter(1),
      );
      if (aiSpan) {
        knownSpans.push(aiSpan);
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
      const beforeSpan = resolveStageSpan(
        timing.beforeInvokeActionHookStart,
        timing.beforeInvokeActionHookEnd,
        nextBoundaryAfter(2),
      );
      const callActionSpan = resolveStageSpan(
        timing.callActionStart,
        timing.callActionEnd,
        nextBoundaryAfter(3),
      );
      const afterSpan = resolveStageSpan(
        timing.afterInvokeActionHookStart,
        timing.afterInvokeActionHookEnd,
        nextBoundaryAfter(4),
      );

      let taskActionTotal = 0;
      if (beforeSpan) {
        knownSpans.push(beforeSpan);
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
        knownSpans.push(callActionSpan);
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
        knownSpans.push(afterSpan);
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
      const afterSnapSpan = resolveStageSpan(
        timing.captureAfterCallingSnapshotStart,
        timing.captureAfterCallingSnapshotEnd,
        nextBoundaryAfter(5),
      );
      if (afterSnapSpan) {
        knownSpans.push(afterSnapSpan);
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

      // 5. Uncovered complement intervals within [taskStart, taskEnd] -> Framework Overhead
      if (
        taskStart !== undefined &&
        taskEnd !== undefined &&
        taskEnd > taskStart
      ) {
        const complementSpans = subtractIntervals(
          [taskStart, taskEnd],
          knownSpans,
        );
        for (const [cStart, cEnd] of complementSpans) {
          const dur = cEnd - cStart;
          if (dur > 0) {
            otherSamples.push({
              durationMs: dur,
              label: displayLabel,
              executionIndex,
              task,
            });
            segments.push({
              id: nextSegId(),
              category: 'other',
              subKey: 'other:framework',
              label: 'Framework Overhead',
              start: cStart,
              end: cEnd,
              durationMs: dur,
              executionIndex,
              executionName: execName,
              task,
            });
          }
        }
      } else {
        const taskTotal = finiteNumber(timing.cost) ?? 0;
        const unaccounted = Math.max(0, taskTotal - accountedMs);
        if (unaccounted > 0) {
          otherSamples.push({
            durationMs: unaccounted,
            label: displayLabel,
            executionIndex,
            task,
          });
        }
      }
    }
  }

  const wallTimeMs =
    wallTimeStart !== undefined &&
    wallTimeEnd !== undefined &&
    wallTimeEnd >= wallTimeStart
      ? wallTimeEnd - wallTimeStart
      : 0;

  const combinedOtherSamples = [...idleSamples, ...otherSamples];
  const sumSamples = (arr: SampleEntry[]) =>
    arr.reduce((acc, s) => acc + s.durationMs, 0);

  const cumulativeTotalMs =
    sumSamples(screenshotAllSamples) +
    sumSamples(modelAllSamples) +
    sumSamples(actionTaskSamples) +
    sumSamples(combinedOtherSamples);

  if (wallTimeMs > 0 && cumulativeTotalMs > wallTimeMs) {
    hasOverlap = true;
  }

  // In sequential runs cumulativeTotalMs === wallTimeMs; under concurrent overlap
  // normalizing by cumulativeTotalMs keeps shares within 0..100% while preserving
  // exact cumulative Total / Count / Avg values.
  const shareDenominatorMs =
    hasOverlap && cumulativeTotalMs > 0 ? cumulativeTotalMs : wallTimeMs;

  // Build ordered category rows
  const modelChildren: TimingCategoryRow[] = Array.from(
    modelSubSamples.entries(),
  )
    .map(([key, { label, samples }]) => ({
      key,
      category: 'model' as const,
      label,
      ...computeDistribution(samples, shareDenominatorMs),
    }))
    .sort((a, b) => b.totalMs - a.totalMs);

  const actionChildren: TimingCategoryRow[] = [
    {
      key: 'action:callAction',
      category: 'action' as const,
      label: 'Execute Action',
      ...computeDistribution(actionSubSamples.callAction, shareDenominatorMs),
    },
    {
      key: 'action:beforeHook',
      category: 'action' as const,
      label: 'Pre-action Wait',
      ...computeDistribution(actionSubSamples.beforeHook, shareDenominatorMs),
    },
    {
      key: 'action:afterHook',
      category: 'action' as const,
      label: 'Post-action Wait',
      ...computeDistribution(actionSubSamples.afterHook, shareDenominatorMs),
    },
  ].filter((row) => row.count > 0);

  const screenshotChildren: TimingCategoryRow[] = [
    {
      key: 'screenshot:getUiContext',
      category: 'screenshot' as const,
      label: 'getUiContext (pre)',
      ...computeDistribution(
        screenshotSubSamples.getUiContext,
        shareDenominatorMs,
      ),
    },
    {
      key: 'screenshot:afterCalling',
      category: 'screenshot' as const,
      label: 'after-calling snapshot (post)',
      ...computeDistribution(
        screenshotSubSamples.afterCalling,
        shareDenominatorMs,
      ),
    },
  ].filter((row) => row.count > 0);

  const otherChildren: TimingCategoryRow[] = [
    {
      key: 'other:externalIdle',
      category: 'other' as const,
      label: 'External Idle (between steps)',
      ...computeDistribution(idleSamples, shareDenominatorMs),
    },
    {
      key: 'other:framework',
      category: 'other' as const,
      label: 'Framework Overhead',
      ...computeDistribution(otherSamples, shareDenominatorMs),
    },
  ].filter((row) => row.count > 0);

  const categories: TimingCategoryRow[] = [
    {
      key: 'screenshot',
      category: 'screenshot',
      label: 'Screenshot & UI Context',
      ...computeDistribution(screenshotAllSamples, shareDenominatorMs),
      children: screenshotChildren,
    },
    {
      key: 'model',
      category: 'model',
      label: 'Model Calls',
      ...computeDistribution(modelAllSamples, shareDenominatorMs),
      children: modelChildren,
    },
    {
      key: 'action',
      category: 'action',
      label: 'Action & Wait',
      ...computeDistribution(actionTaskSamples, shareDenominatorMs),
      children: actionChildren,
    },
    {
      key: 'other',
      category: 'other',
      label: 'Idle & Other',
      ...computeDistribution(combinedOtherSamples, shareDenominatorMs),
      children: otherChildren,
    },
  ];

  segments.sort((a, b) => a.start - b.start);

  return {
    wallTimeMs,
    wallTimeStart,
    wallTimeEnd,
    cumulativeTotalMs,
    hasOverlap,
    executionCount: dump.executions.length,
    taskCount,
    categories,
    segments,
  };
}
