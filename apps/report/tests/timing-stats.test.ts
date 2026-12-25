import type { ExecutionTask, GroupedActionDump } from '@midscene/core';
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
        {
          name: 'Act - Click button',
          logTime: 1000,
          tasks: [planTask, actionTask],
        },
        {
          name: 'Assert - Result visible',
          logTime: 9850,
          tasks: [assertTask],
        },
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
    expect(result.categories).toEqual([]);
    expect(result.segments).toEqual([]);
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
