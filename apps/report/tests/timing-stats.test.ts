import {
  ExecutionDump,
  type ExecutionTask,
  type GroupedActionDump,
} from '@midscene/core';
import { describe, expect, it } from '@rstest/core';
import {
  buildNiceTimelineTicks,
  collectReportTimingBreakdown,
  computePercentile,
  formatAxisTick,
} from '../src/utils/timing-stats';

function createTask(overrides: Partial<ExecutionTask>): ExecutionTask {
  return {
    taskId: `task-${Math.random().toString(36).slice(2, 8)}`,
    type: 'Planning',
    subType: 'Plan',
    status: 'finished',
    executor: async () => {},
    ...overrides,
  };
}

describe('computePercentile', () => {
  it('computes P50, P90, P95 with linear interpolation', () => {
    const sorted = [100, 200, 300, 400, 500];
    expect(computePercentile(sorted, 0.5)).toBe(300);
    expect(computePercentile(sorted, 0.9)).toBe(460);
    expect(computePercentile(sorted, 0.95)).toBe(480);
  });

  it('handles empty and single-element arrays', () => {
    expect(computePercentile([], 0.5)).toBe(0);
    expect(computePercentile([250], 0.95)).toBe(250);
  });
});

describe('collectReportTimingBreakdown', () => {
  it('separates model, action, screenshot, external idle gaps, and framework overhead', () => {
    const planTask = createTask({
      taskId: 'plan-1',
      type: 'Planning',
      subType: 'Plan',
      timing: {
        start: 1000,
        getUiContextStart: 1000,
        getUiContextEnd: 1200, // 200ms screenshot
        callAiStart: 1200,
        callAiEnd: 3200, // 2000ms model (Plan)
        captureAfterCallingSnapshotStart: 3200,
        captureAfterCallingSnapshotEnd: 3500, // 300ms screenshot
        end: 3500,
        cost: 2500,
      },
    });

    const actionTask = createTask({
      taskId: 'tap-1',
      type: 'Action Space',
      subType: 'Tap',
      timing: {
        start: 3550, // 50ms intra-execution gap -> other
        getUiContextStart: 3550,
        getUiContextEnd: 3650, // 100ms screenshot
        beforeInvokeActionHookStart: 3650,
        beforeInvokeActionHookEnd: 3850, // 200ms beforeHook
        callActionStart: 3850,
        callActionEnd: 4150, // 300ms callAction
        afterInvokeActionHookStart: 4150,
        waitForActionReadyStart: 4150,
        waitForActionReadyEnd: 4650, // nested inside afterHook, not double-counted
        afterInvokeActionHookEnd: 4650, // 500ms afterHook
        captureAfterCallingSnapshotStart: 4650,
        captureAfterCallingSnapshotEnd: 4850, // 200ms screenshot
        end: 4850,
        cost: 1300,
      },
    });

    // 5000ms external idle gap between execution 1 (ends 4850) and execution 2 (starts 9850)
    const assertTask = createTask({
      taskId: 'assert-1',
      type: 'Insight',
      subType: 'Assert',
      timing: {
        start: 9850,
        getUiContextStart: 9850,
        getUiContextEnd: 10050, // 200ms screenshot
        callAiStart: 10050,
        callAiEnd: 11550, // 1500ms model (Assert)
        captureAfterCallingSnapshotStart: 11550,
        captureAfterCallingSnapshotEnd: 11850, // 300ms screenshot
        end: 11850,
        cost: 2000,
      },
    });

    const dump: Pick<GroupedActionDump, 'executions'> = {
      executions: [
        new ExecutionDump({
          name: 'Act - Click button',
          logTime: 1000,
          tasks: [planTask, actionTask],
        }),
        new ExecutionDump({
          name: 'Assert - Result visible',
          logTime: 9850,
          tasks: [assertTask],
        }),
      ],
    };

    const result = collectReportTimingBreakdown(dump);

    // Wall time: 11850 - 1000 = 10850ms
    expect(result.wallTimeMs).toBe(10850);
    expect(result.executionCount).toBe(2);
    expect(result.taskCount).toBe(3);

    // Fixed category order: Screenshot -> Model -> Action -> Idle & Other
    expect(result.categories.map((c) => c.key)).toEqual([
      'screenshot',
      'model',
      'action',
      'other',
    ]);

    const byKey = Object.fromEntries(result.categories.map((c) => [c.key, c]));

    // Screenshot: getUiContext (200 + 100 + 200 = 500) + afterCalling (300 + 200 + 300 = 800) = 1300
    expect(byKey.screenshot.totalMs).toBe(1300);
    expect(byKey.screenshot.count).toBe(6);

    // Model: 2000 (Plan) + 1500 (Assert) = 3500
    expect(byKey.model.totalMs).toBe(3500);
    expect(byKey.model.count).toBe(2);
    expect(byKey.model.avgMs).toBe(1750);
    expect(byKey.model.maxMs).toBe(2000);
    expect(byKey.model.slowestItem?.task).toBe(planTask);
    expect(byKey.model.children?.map((c) => [c.label, c.totalMs])).toEqual([
      ['Plan', 2000],
      ['Insight', 1500],
    ]);

    // Action: 200 (beforeHook) + 300 (callAction) + 500 (afterHook) = 1000 (waitForActionReady not double-counted)
    expect(byKey.action.totalMs).toBe(1000);
    expect(byKey.action.count).toBe(1);
    expect(byKey.action.children?.map((c) => [c.label, c.totalMs])).toEqual([
      ['Execute Action', 300],
      ['Pre-action Wait', 200],
      ['Post-action Wait', 500],
    ]);

    // Idle & Other: 5000ms external idle gap + 50ms intra-execution gap = 5050ms
    expect(byKey.other.totalMs).toBe(5050);
    expect(byKey.other.children?.map((c) => [c.label, c.totalMs])).toEqual([
      ['External Idle (between steps)', 5000],
      ['Framework Overhead', 50],
    ]);
    const idleSegments = result.segments.filter(
      (s) => s.subKey === 'other:externalIdle',
    );
    expect(idleSegments).toHaveLength(1);
    expect(idleSegments[0].durationMs).toBe(5000);
    expect(idleSegments[0].task).toBe(assertTask);

    // Sum of all categories equals wallTimeMs exactly
    const sum = result.categories.reduce((acc, c) => acc + c.totalMs, 0);
    expect(sum).toBe(result.wallTimeMs);
  });

  it('returns empty breakdown for null or empty dump', () => {
    const result = collectReportTimingBreakdown(null);
    expect(result.wallTimeMs).toBe(0);
    expect(result.cumulativeTotalMs).toBe(0);
    expect(result.hasOverlap).toBe(false);
    expect(result.categories).toEqual([]);
    expect(result.segments).toEqual([]);
  });

  it('normalizes shares to 100% when concurrent calls overlap', () => {
    const t1 = createTask({
      taskId: 'ai-1',
      type: 'Insight',
      subType: 'Query',
      timing: {
        start: 1000,
        callAiStart: 1000,
        callAiEnd: 3000,
        end: 3000,
        cost: 2000,
      },
    });
    const t2 = createTask({
      taskId: 'ai-2',
      type: 'Insight',
      subType: 'Assert',
      timing: {
        start: 2000,
        callAiStart: 2000,
        callAiEnd: 4000,
        end: 4000,
        cost: 2000,
      },
    });

    const result = collectReportTimingBreakdown({
      executions: [
        new ExecutionDump({ name: 'Query A', logTime: 1000, tasks: [t1] }),
        new ExecutionDump({ name: 'Assert B', logTime: 2000, tasks: [t2] }),
      ],
    });

    expect(result.wallTimeMs).toBe(3000);
    expect(result.cumulativeTotalMs).toBe(4000);
    expect(result.hasOverlap).toBe(true);

    const byKey = Object.fromEntries(result.categories.map((c) => [c.key, c]));
    expect(byKey.model.totalMs).toBe(4000);
    expect(byKey.model.share).toBe(1);
    const totalShare = result.categories.reduce((acc, c) => acc + c.share, 0);
    expect(totalShare).toBeCloseTo(1, 6);
  });

  it('computes external idle gaps even when executions are out of chronological order', () => {
    const laterTask = createTask({
      taskId: 'later',
      type: 'Insight',
      subType: 'Assert',
      timing: {
        start: 3000,
        callAiStart: 3000,
        callAiEnd: 4000,
        end: 4000,
        cost: 1000,
      },
    });
    const earlierTask = createTask({
      taskId: 'earlier',
      type: 'Insight',
      subType: 'Query',
      timing: {
        start: 1000,
        callAiStart: 1000,
        callAiEnd: 2000,
        end: 2000,
        cost: 1000,
      },
    });

    const result = collectReportTimingBreakdown({
      executions: [
        new ExecutionDump({
          name: 'Second in time',
          logTime: 3000,
          tasks: [laterTask],
        }),
        new ExecutionDump({
          name: 'First in time',
          logTime: 1000,
          tasks: [earlierTask],
        }),
      ],
    });

    expect(result.wallTimeMs).toBe(3000);
    expect(result.hasOverlap).toBe(false);
    const byKey = Object.fromEntries(result.categories.map((c) => [c.key, c]));
    expect(byKey.other.totalMs).toBe(1000);

    const idleSeg = result.segments.find(
      (s) => s.subKey === 'other:externalIdle',
    );
    expect(idleSeg).toBeDefined();
    expect(idleSeg?.start).toBe(2000);
    expect(idleSeg?.end).toBe(3000);
    expect(idleSeg?.gapDetail).toEqual({
      fromExecutionIndex: 1,
      fromExecutionName: 'First in time',
      toExecutionIndex: 0,
      toExecutionName: 'Second in time',
    });
  });

  it('attributes failed unclosed action stages to Action instead of Framework Overhead', () => {
    const failedTap = createTask({
      taskId: 'failed-tap',
      type: 'Action Space',
      subType: 'Tap',
      status: 'failed',
      timing: {
        start: 1000,
        getUiContextStart: 1000,
        getUiContextEnd: 1200,
        callActionStart: 1200,
        // callActionEnd intentionally missing due to thrown error
        end: 6200,
        cost: 5200,
      },
    });

    const result = collectReportTimingBreakdown({
      executions: [
        new ExecutionDump({
          name: 'Tap - Submit',
          logTime: 1000,
          tasks: [failedTap],
        }),
      ],
    });

    const byKey = Object.fromEntries(result.categories.map((c) => [c.key, c]));
    expect(byKey.screenshot.totalMs).toBe(200);
    expect(byKey.action.totalMs).toBe(5000);
    expect(byKey.other.totalMs).toBe(0);
    expect(byKey.action.children?.map((c) => [c.label, c.totalMs])).toEqual([
      ['Execute Action', 5000],
    ]);
  });

  it('emits timeline segments for task complement overhead and intra-execution task gaps', () => {
    const t1 = createTask({
      taskId: 't1',
      type: 'Planning',
      subType: 'Plan',
      timing: {
        start: 1000,
        callAiStart: 1100,
        callAiEnd: 1900, // 800ms model, 100ms before + 100ms after -> 200ms framework overhead
        end: 2000,
        cost: 1000,
      },
    });
    const t2 = createTask({
      taskId: 't2',
      type: 'Planning',
      subType: 'Locate',
      timing: {
        start: 2150, // 150ms intra-execution task gap
        callAiStart: 2150,
        callAiEnd: 2650,
        end: 2650,
        cost: 500,
      },
    });

    const result = collectReportTimingBreakdown({
      executions: [
        new ExecutionDump({
          name: 'Act - Open',
          logTime: 1000,
          tasks: [t1, t2],
        }),
      ],
    });

    const byKey = Object.fromEntries(result.categories.map((c) => [c.key, c]));
    expect(byKey.other.totalMs).toBe(350);

    const frameworkSegments = result.segments.filter(
      (s) => s.subKey === 'other:framework',
    );
    expect(
      frameworkSegments.map((s) => [s.start, s.end, s.durationMs]),
    ).toEqual([
      [1000, 1100, 100],
      [1900, 2000, 100],
      [2000, 2150, 150],
    ]);
    const segSum = frameworkSegments.reduce((acc, s) => acc + s.durationMs, 0);
    expect(segSum).toBe(byKey.other.totalMs);
  });
});

describe('buildNiceTimelineTicks', () => {
  it('picks clean integer intervals for multi-minute spans', () => {
    const ticks = buildNiceTimelineTicks(136_500);
    expect(ticks.map((t) => t.label)).toEqual([
      '0s',
      '30s',
      '1m',
      '1m 30s',
      '2m',
      '2m 17s',
    ]);
  });

  it('avoids colliding ticks near the right edge', () => {
    const ticks = buildNiceTimelineTicks(125_000);
    // 120s is at 96% (> 90%) so it should be skipped before the end tick
    expect(ticks.map((t) => t.label)).toEqual([
      '0s',
      '30s',
      '1m',
      '1m 30s',
      '2m 5s',
    ]);
  });

  it('formats sub-second and zero values cleanly', () => {
    expect(formatAxisTick(0)).toBe('0s');
    expect(formatAxisTick(500)).toBe('500ms');
    expect(formatAxisTick(60_000)).toBe('1m');
    expect(buildNiceTimelineTicks(0)).toEqual([]);
  });
});
