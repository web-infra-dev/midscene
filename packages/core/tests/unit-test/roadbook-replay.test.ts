import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Agent, type ReplayOptions } from '@/agent';
import { standardPlan } from '@/ai-model/workflows/planning';
import * as planningActual from '@/ai-model/workflows/planning' with {
  rstest: 'importActual',
};
import { matchEcho } from '@/ai-model/workflows/replay/echo-match';
import { actionInputParamSchema, defineActionTap } from '@/device';
import { deriveCaseStatus, deriveTaskStatus } from '@/dump/task-status';
import { collectTestRunReportMetrics } from '@/test-runner/reporting/metrics';
rs.mock('@/ai-model/workflows/planning', () => ({
  ...planningActual,
  standardPlan: rs.fn(),
}));
rs.mock('@/ai-model/workflows/replay/echo-match', () => ({
  matchEcho: rs.fn(),
}));
import { loadRoadbook } from '@/agent/roadbook-replay';
import { getMidsceneLocationSchema } from '@/ai-model';
import { type Roadbook, parseRoadbookHtml } from '@/roadbook/schema';

import { ScreenshotItem } from '@/screenshot-item';
import { ModelConfigManager } from '@midscene/shared/env';
import { afterEach, describe, expect, it, rs } from '@rstest/core';
import { z } from 'zod';

const image = `data:image/png;base64,${readFileSync(join(__dirname, '../fixtures/roadbook.png')).toString('base64')}`;
const step = (id = 1) => ({
  id,
  action: {
    type: 'Tap',
    param: {
      locate: [120, 210],
    },
  },
  desc: '点击注册',
  before: { screenshotRef: 'shot-1' },
  after: { screenshotRef: 'shot-1' },
});
const roadbook = (): Roadbook => ({
  schemaVersion: 1,
  meta: {
    title: '注册',
    createdAt: '2026-11-27T00:00:00Z',
    updatedAt: '2026-11-27T00:00:00Z',
  },
  task: { prompt: '注册 Tom' },
  steps: [step(), step(2)],
  screenshots: { 'shot-1': { width: 1000, height: 800, dataUrl: image } },
});
const html = (value: unknown) =>
  `<script id="story-data" type="application/json">${JSON.stringify(value)}</script>`;
const directories: string[] = [];
async function directory() {
  const value = await mkdtemp(join(tmpdir(), 'midscene-replay-'));
  directories.push(value);
  return value;
}

afterEach(async () => {
  rs.unstubAllEnvs();
  rs.restoreAllMocks();
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe('roadbook loading', () => {
  it('round-trips the SDK schema and rejects old or incomplete data', () => {
    expect(parseRoadbookHtml(html(roadbook()))).toEqual(roadbook());
    expect(() => parseRoadbookHtml('no json')).toThrow('story-data');
    expect(() =>
      parseRoadbookHtml(
        html({ ...roadbook(), steps: [{ ...step(), action: 'Tap' }] }),
      ),
    ).toThrow();
    expect(() =>
      parseRoadbookHtml(html({ ...roadbook(), steps: [step(), step()] })),
    ).toThrow();
  });

  it('reads reordered attributes and rejects duplicate entries, invalid metadata and dangling resources', () => {
    const value = roadbook();
    expect(
      parseRoadbookHtml(
        `<script data-debug="yes" type='application/json' id='story-data'>${JSON.stringify(value)}</script>`,
      ),
    ).toEqual(value);
    expect(() => parseRoadbookHtml(html(value) + html(value))).toThrow(
      'exactly one',
    );
    expect(() =>
      parseRoadbookHtml(
        `<script id="story-data" type="text/javascript">{}</script>`,
      ),
    ).toThrow('application/json');
    for (const patch of [
      { meta: { ...value.meta, title: '  ' } },
      { meta: { ...value.meta, createdAt: '2026-11-27T00:00:00' } },
      { meta: { ...value.meta, updatedAt: '2026-11-26T00:00:00Z' } },
      { screenshots: {} },
      { steps: [{ ...step(), locators: {} }] },
    ]) {
      expect(() => parseRoadbookHtml(html({ ...value, ...patch }))).toThrow();
    }
    expect(
      parseRoadbookHtml(
        html({ ...value, steps: [step(9), step(2)] }),
      ).steps.map((s) => s.id),
    ).toEqual([9, 2]);
  });

  it('loads the embedded task independently of title and times, and checks real image dimensions', async () => {
    const root = await directory();
    const file = join(root, 'story.html');
    const value = roadbook();
    value.meta.title = '随意编辑的名称';
    await writeFile(file, html(value));
    expect((await loadRoadbook(file)).meta.title).toBe('随意编辑的名称');
    value.screenshots['shot-1'].width = 1100;
    await writeFile(file, html(value));
    await expect(loadRoadbook(file)).rejects.toThrow('dimensions');
  });

  it('resolves paths from the working directory without searching for missing files', async () => {
    const root = await directory();
    const file = join(root, 'any-name.html');
    await writeFile(file, html(roadbook()));
    expect(await loadRoadbook(file)).toEqual(roadbook());
    expect(await loadRoadbook(relative(process.cwd(), file))).toEqual(
      roadbook(),
    );
    const missing = join(root, 'missing.html');
    await expect(
      loadRoadbook(relative(process.cwd(), missing)),
    ).rejects.toMatchObject({
      code: 'ENOENT',
      path: missing,
    });
    await expect(loadRoadbook('')).rejects.toThrow('requires a path');
    await expect(loadRoadbook({} as any)).rejects.toThrow('requires a path');
  });
});

// Use a real session to exercise task transitions and report status.
import { ExecutionSession } from '@/agent/execution-session';
import type { ActionReportOptions } from '@/agent/tasks';

function firstPlan(args: unknown[]) {
  const { replayFallback, handoffContext } = args.at(-1) as ActionReportOptions;
  return {
    type: 'Planning' as const,
    subType: 'Plan',
    param: { replayFallback, handoffContext },
    executor: async () => {},
  };
}

function setup(
  failure?: 'unknown' | 'hook',
  replaySettings: Record<string, string> = {
    MIDSCENE_REPLAY_MODEL_FAMILY: 'echo',
  },
) {
  const agent = Object.create(Agent.prototype);
  const getUIContext = rs.fn(async () => ({
    shrunkShotToLogicalRatio: 0.5,
    screenshot: ScreenshotItem.create(image, Date.now()),
    shotSize: { width: 1000, height: 800 },
  }));
  const terminalEvents: string[] = [];
  const session = new ExecutionSession('Replay', getUIContext as any, {
    onTaskEvent: ({ kind, task }) => {
      if (kind === 'finish' || kind === 'error' || kind === 'cancel') {
        terminalEvents.push(`${task.subType}:${kind}`);
      }
    },
  });
  const runPlans = rs.fn(async (_title, plans) =>
    session.appendAndRun({
      type: 'Action Space',
      subType: plans[0].type,
      param: plans[0].param,
      executor: async ({ task }) => {
        if (failure) {
          if (failure !== 'hook') task.timing!.callActionStart = 1;
          throw new Error('action error');
        }
      },
    }),
  );
  const action = rs.fn(async (...args: unknown[]) => {
    await session.appendAndRun(firstPlan(args), { allowWhenError: true });
    // The planner can finish without another action after inspecting the UI.
    await session.appendAndRun([]);
  });
  Object.assign(agent, {
    modelConfigManager: new ModelConfigManager({
      MIDSCENE_MODEL_NAME: 'planner',
      MIDSCENE_MODEL_BASE_URL: 'https://planning.invalid',
      MIDSCENE_REPLAY_MODEL_NAME: 'fixture',
      MIDSCENE_REPLAY_MODEL_BASE_URL: 'https://echo.invalid',
      MIDSCENE_REPLAY_MODEL_API_KEY: 'secret-token',
      ...replaySettings,
    }),
    interface: { interfaceType: 'puppeteer' },
    fullActionSpace: [
      {
        name: 'Tap',
        paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
      },
      { name: 'KeyboardPress', paramSchema: z.object({ keyName: z.string() }) },
      { name: 'Input', paramSchema: actionInputParamSchema },
      {
        name: 'CustomDrag',
        paramSchema: z.object({
          origin: getMidsceneLocationSchema(),
          destination: getMidsceneLocationSchema(),
          start: z.string(),
        }),
      },
    ],
    resolveModelRuntime: rs.fn(),
    resolveUserContext: () => 'User rules',
    resolveReplanningCycleLimit: () => 10,
    withReportOperation: (run: () => Promise<void>) => run(),
    taskExecutor: { createActionSession: () => session, runPlans, action },
  });
  const run = async (value: Roadbook, options: ReplayOptions = {}) => {
    const file = join(await directory(), 'story.html');
    await writeFile(file, html(value));
    await agent.replay(file, options);
  };
  return {
    run,
    action,
    runPlans,
    session,
    resolveModelRuntime: agent.resolveModelRuntime,
    tasks: session.getRunner().tasks,
    terminalEvents,
  };
}

it('records one Step per action, including screenshots without Echo, with no extra final Plan', async () => {
  const { run, tasks, action, resolveModelRuntime } = setup();
  const value = roadbook();
  value.steps[1] = {
    ...step(2),
    action: { type: 'KeyboardPress', param: { keyName: 'Enter' } },
    desc: '按回车',
  };
  rs.mocked(matchEcho)
    .mockClear()
    .mockResolvedValue({
      status: 'MATCH',
      clientElapsedMs: 30,
      usage: {
        time_cost: 18,
        model_name: 'fixture',
        slot: 'replay',
        total_tokens: 80,
        request_id: 'call-1',
      },
      point: { x: 50, y: 60 },
    });
  await run(value);
  expect(tasks.map((t) => t.subType)).toEqual([
    'Step',
    'Tap',
    'Step',
    'KeyboardPress',
  ]);
  expect(tasks.map((task) => task.hitBy?.from)).toEqual([
    'Replay',
    undefined,
    'Replay',
    undefined,
  ]);
  expect(tasks[0].output.calls[0].response.point).toEqual({ x: 50, y: 60 });
  expect(tasks[2].uiContext?.screenshot.base64).toBe(image);
  expect(tasks[0].usages).toEqual([
    {
      name: 'locate',
      usage: {
        time_cost: 18,
        intent: 'replay',
        slot: 'replay',
        model_name: 'fixture',
        total_tokens: 80,
        request_id: 'call-1',
      },
    },
  ]);
  expect(rs.mocked(matchEcho).mock.calls[0][0]).toMatchObject({
    modelName: 'fixture',
    modelFamily: 'echo',
    openaiApiKey: 'secret-token',
  });
  expect(tasks[2].usages).toBeUndefined();
  expect(tasks[2].timing?.callAiStart).toBeUndefined();
  expect(tasks[2].param.stepId).toBe(2);
  expect(tasks[0].param.totalSteps).toBe(2);
  expect(tasks[2].output.calls).toEqual([]);
  expect(JSON.stringify(tasks)).not.toContain('secret-token');
  expect(matchEcho).toHaveBeenCalledTimes(1);
  expect(resolveModelRuntime).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
});
it('passes completed steps to aiAct in the same session without dispatching a refused action', async () => {
  const { run, action, tasks, runPlans, session } = setup();
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'MATCH', point: { x: 10, y: 60 } })
    .mockResolvedValueOnce({ status: 'NOT_FOUND' });
  await run(roadbook(), { fallbackStrategy: 'goal-first' });
  expect(tasks.map((t) => t.subType)).toEqual(['Step', 'Tap', 'Step', 'Plan']);
  expect(runPlans).toHaveBeenCalledTimes(1);
  expect(tasks[2].hitBy).toBeUndefined();
  expect(tasks[2].usages).toBeUndefined();
  expect(tasks[2].timing?.callAiEnd).toBeDefined();
  expect(tasks[2].output.fallback).toBeUndefined();
  expect(tasks[3].param.replayFallback).toEqual({
    stepId: 2,
    reason: 'NOT_FOUND',
    actionState: 'not executed',
  });
  expect(deriveTaskStatus(tasks[2])).toBe('failed');
  expect(tasks[2].output.calls[0].response.status).toBe('NOT_FOUND');
  expect(tasks[2].uiContext?.screenshot.base64).toBe(image);
  expect(session.isInErrorState()).toBe(false);
  expect(action.mock.calls[0][0]).toBe('注册 Tom');
  expect(action.mock.calls[0][3]).toBe('User rules');
  const options = action.mock.calls[0].at(-1) as {
    session: ExecutionSession;
    handoffContext: { prompt: string; images: { url: string }[] };
  };
  expect(options.session).toBe(session);
  const { prompt, images } = options.handoffContext;
  expect(prompt).toContain('点击注册');
  expect(prompt).toContain('not executed; reason: NOT_FOUND');
  expect(prompt).toContain('1: locate');
  expect(prompt).not.toMatch(/center|120,210|base64/);
  expect(images).toHaveLength(1);
  expect(images[0].url).toMatch(/^data:image/);
  expect(images[0].url).not.toBe(image);
});
it('preserves a failed Echo request without dispatching a stale target', async () => {
  const { run, tasks, runPlans, action } = setup();
  rs.mocked(matchEcho).mockRejectedValueOnce(new Error('offline'));
  await expect(run(roadbook())).rejects.toThrow('offline');
  expect(tasks[0].status).toBe('failed');
  expect(action).not.toHaveBeenCalled();
  expect(runPlans).not.toHaveBeenCalled();
});

it('validates every target before dispatching the first action', async () => {
  const { run, runPlans } = setup();
  const value = roadbook();
  value.steps[1].action.param = { locate: [1000, 1] };
  await expect(run(value)).rejects.toThrow('Invalid roadbook point');
  expect(runPlans).not.toHaveBeenCalled();
});

it('allows platform differences and hands off only at an unsupported action', async () => {
  const { run, action, tasks, runPlans } = setup();
  const value = roadbook();
  value.meta.platform = 'android';
  value.steps = [
    {
      ...step(7),
      desc: '按回车',
      action: { type: 'KeyboardPress', param: { keyName: 'Enter' } },
    },
    {
      ...step(3),
      action: {
        type: 'CustomAction',
        param: { start: 'today', icon: [99, 88] },
      },
    },
    {
      ...step(6),
      desc: '输入验证码',
      action: { type: 'Input', param: { value: '123456', locate: [15, 20] } },
    },
  ];
  await run(value, { fallbackStrategy: 'goal-first' });
  expect(runPlans).toHaveBeenCalledTimes(1);
  expect(tasks[2].status).toBe('failed');
  expect(tasks[2].errorMessage).toContain('CustomAction');
  expect(tasks[2].output).toMatchObject({
    miss: 'UNSUPPORTED_ACTION',
    calls: [],
  });
  expect(tasks[3].param.replayFallback).toMatchObject({
    stepId: 3,
    reason: 'UNSUPPORTED_ACTION',
  });
  const { handoffContext } = action.mock.calls[0].at(-1) as {
    handoffContext: { prompt: string; images: { url: string }[] };
  };
  expect(handoffContext.prompt).toMatch(/Enter.*CustomAction.*123456/s);
  expect(handoffContext.prompt).not.toMatch(/locate|99,88|Numbered boxes/);
  expect(handoffContext.images[0].url).toBe(image);
});

function createTapAgent(
  waitForActionReady: () => Promise<void>,
  interfaceType = 'playwright',
) {
  const tap = rs.fn(async () => {});
  const device = {
    interfaceType,
    actionSpace: () => [defineActionTap(tap)],
    size: async () => ({ width: 1000, height: 800 }),
    screenshotBase64: async () => image,
    destroy: async () => {},
  };
  const agent = new Agent(device as any, {
    generateReport: false,
    autoPrintReportMsg: false,
    modelConfig: {
      MIDSCENE_MODEL_NAME: 'planner',
      MIDSCENE_MODEL_BASE_URL: 'https://planning.invalid',
      MIDSCENE_REPLAY_MODEL_NAME: 'fixture',
      MIDSCENE_REPLAY_MODEL_FAMILY: 'echo',
      MIDSCENE_REPLAY_MODEL_BASE_URL: 'https://echo.invalid',
    },
    waitForActionReady,
  });
  return { agent, tap };
}

it('replays a supported action on a non-Web device', async () => {
  const { agent, tap } = createTapAgent(async () => {}, 'android');
  const file = join(await directory(), 'story.html');
  await writeFile(file, html({ ...roadbook(), steps: [step()] }));
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 120, y: 210 },
  });
  try {
    await agent.replay(relative(process.cwd(), file));
    expect(tap).toHaveBeenCalledOnce();
    const tapTask = agent.dump.executions[0].tasks[1];
    expect(tapTask.locateFields).toEqual(['locate']);
    expect(tapTask.param.locate).toEqual({
      center: [120, 210],
      description: step().desc,
    });
  } finally {
    await agent.destroy();
  }
});

it('reports AI actions only during handoff and carries resolved targets into the next handoff', async () => {
  const { agent, tap } = createTapAgent(async () => {});
  const file = join(await directory(), 'story.html');
  await writeFile(
    file,
    html({ ...roadbook(), steps: [step(), step(2), step(3)] }),
  );
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'NOT_FOUND' })
    .mockResolvedValueOnce({ status: 'NOT_FOUND' })
    .mockResolvedValueOnce({ status: 'MATCH', point: { x: 30, y: 40 } });
  tap.mockRejectedValueOnce(new Error('target moved'));
  const planTap = (prompt: string) => ({
    actions: [
      {
        type: 'Tap',
        param: { locate: { prompt, locatedPixelResult: { center: [20, 30] } } },
      },
    ],
    log: prompt,
    shouldContinuePlanning: true,
  });
  const done = {
    actions: [],
    log: 'done',
    shouldContinuePlanning: false,
    finalizeSuccess: true,
  };
  rs.mocked(standardPlan)
    .mockResolvedValueOnce(planTap('Old button'))
    .mockResolvedValueOnce(planTap('User menu'))
    .mockResolvedValueOnce(done)
    .mockResolvedValueOnce(done);
  const phases: string[] = [];
  agent.addProgressListener(({ phase }) => {
    if (phase.includes('action')) phases.push(phase);
  });
  try {
    await agent.replay(file);
    expect(tap).toHaveBeenCalledTimes(3);
    expect(phases).toEqual([
      'plan_action',
      'action_running',
      'action_failed',
      'plan_action',
      'action_running',
      'action_done',
    ]);
    const handoffs = agent.dump.executions[0].tasks.filter(
      (t) => t.param?.replayFallback,
    );
    expect(handoffs).toHaveLength(2);
    const history = handoffs[1].param.handoffContext.prompt;
    expect(history).toContain('"locate":"User menu"');
    expect(history).not.toMatch(/Old button|center|20,30|base64/);
  } finally {
    await agent.destroy();
  }
});

it('keeps overlapping replays on one device in separate executions', async () => {
  const { agent, tap } = createTapAgent(async () => {});
  const file = join(await directory(), 'story.html');
  await writeFile(file, html({ ...roadbook(), steps: [step()] }));
  const match = { status: 'MATCH', point: { x: 120, y: 210 } };
  // Start the second replay while the first one is still matching.
  rs.mocked(matchEcho)
    .mockClear()
    .mockImplementationOnce(async () => {
      await agent.replay(file);
      return match;
    })
    .mockResolvedValueOnce(match);
  try {
    await agent.replay(file);
    expect(tap).toHaveBeenCalledTimes(2);
    expect(
      rs.mocked(matchEcho).mock.calls.map((call) => call[4]?.executionId),
    ).toEqual(agent.dump.executions.map((execution) => execution.id));
    expect(
      agent.dump.executions.map((e) => e.tasks.map((t) => t.subType)),
    ).toEqual([
      ['Step', 'Tap'],
      ['Step', 'Tap'],
    ]);
  } finally {
    await agent.destroy();
  }
});

it.each([
  { delay: 300, expectedCapture: 1100 },
  { delay: 301, expectedCapture: 1401 },
])(
  'applies the UI context cache to Tap $delay ms after the Step snapshot',
  async ({ delay, expectedCapture }) => {
    const { agent, tap } = createTapAgent(async () => {});
    const file = join(await directory(), 'story.html');
    await writeFile(file, html({ ...roadbook(), steps: [step()] }));
    const now = rs.spyOn(Date, 'now').mockReturnValue(1000);
    rs.mocked(matchEcho).mockImplementationOnce(async () => {
      now.mockReturnValue(1100);
      return {
        status: 'MATCH',
        point: { x: 120, y: 210 },
        clientElapsedMs: 100,
      };
    });
    agent.taskExecutor.onTaskStartCallback = (task) => {
      if (task.subType === 'Tap') now.mockReturnValue(1100 + delay);
    };
    try {
      await agent.replay(file);
      expect(tap).toHaveBeenCalledTimes(1);
      const tasks = agent.dump.executions.flatMap((e) => e.tasks);
      expect(tasks.map((t) => t.subType)).toEqual(['Step', 'Tap']);
      expect(tasks[0].uiContext?.screenshot.capturedAt).toBe(1000);
      const afterStep = tasks[0].recorder?.find(
        (item) => item.timing === 'after-calling',
      );
      expect(afterStep?.screenshot?.capturedAt).toBe(1100);
      expect(tasks[1].uiContext?.screenshot.capturedAt).toBe(expectedCapture);
    } finally {
      now.mockRestore();
      await agent.destroy();
    }
  },
);

it('propagates a custom readiness failure without handing off or repeating a successful tap', async () => {
  const { agent, tap } = createTapAgent(async () => {
    throw new Error('loading indicator still visible');
  });
  const handoff = rs
    .spyOn(agent.taskExecutor, 'action')
    .mockRejectedValue(new Error('unexpected handoff'));
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 120, y: 210 },
  });
  const file = join(await directory(), 'story.html');
  await writeFile(file, html(roadbook()));
  try {
    await expect(agent.replay(file)).rejects.toThrow(
      'loading indicator still visible',
    );
    expect(tap).toHaveBeenCalledTimes(1);
    expect(handoff).not.toHaveBeenCalled();
    const tasks = agent.dump.executions.flatMap((e) => e.tasks);
    expect(tasks.map((t) => t.subType)).toEqual(['Step', 'Tap']);
    expect(tasks[0].output.fallback).toBeUndefined();
    expect(tasks[1].status).toBe('failed');
  } finally {
    await agent.destroy();
  }
});

it('recovers from an interrupted action in the same session', async () => {
  const { run, tasks, action, runPlans, session } = setup('unknown');
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 10, y: 40 },
  });
  await run(roadbook(), { fallbackStrategy: 'goal-first' });
  expect(tasks.map((t) => t.subType)).toEqual(['Step', 'Tap', 'Plan']);
  expect(tasks[0].hitBy?.from).toBe('Replay');
  expect(tasks[0].output.miss).toBeUndefined();
  expect(tasks[0].output.fallback).toBeUndefined();
  expect(tasks[0].output.actionState).toBeUndefined();
  expect(tasks[2].param.replayFallback).toEqual({
    stepId: 1,
    reason: 'ACTION_FAILED',
    actionState: 'execution unknown',
  });
  expect(session.isInErrorState()).toBe(false);
  expect(tasks[2].status).toBe('finished');
  expect(deriveTaskStatus(tasks[0])).toBe('passed');
  expect(tasks[1].status).toBe('failed');
  expect(tasks[1].errorMessage).toContain('action error');
  expect(deriveTaskStatus(tasks[1])).toBe('failed');
  expect(deriveCaseStatus([{ tasks }])).toBe('failed');
  expect(runPlans).toHaveBeenCalledTimes(1);
  expect(action.mock.calls[0].at(-1)).toMatchObject({
    handoffContext: { prompt: expect.stringContaining('execution unknown') },
  });
});

function customDragRoadbook() {
  const data = roadbook();
  data.steps = [
    {
      ...step(),
      action: {
        type: 'CustomDrag',
        param: { origin: [100, 95], destination: [710, 630], start: 'today' },
      },
    },
  ];
  return data;
}

it('matches drag targets concurrently and keeps schema order when the destination finishes first', async () => {
  const { run, tasks, runPlans, session } = setup();
  const completed: string[] = [];
  rs.mocked(matchEcho)
    .mockClear()
    .mockImplementationOnce(async () => {
      // Yield to the second request without relying on a wall-clock threshold.
      await Promise.resolve();
      completed.push('origin');
      return {
        status: 'MATCH',
        point: { x: 20, y: 40 },
        clientElapsedMs: 10,
        usage: { request_id: 'a', total_tokens: 50 },
      };
    })
    .mockImplementationOnce(async () => {
      completed.push('destination');
      return {
        status: 'MATCH',
        point: { x: 50, y: 60 },
        clientElapsedMs: 10,
        usage: { request_id: 'b', total_tokens: 70 },
      };
    });
  await run(customDragRoadbook());
  expect(completed).toEqual(['destination', 'origin']);
  const executionId = session.getRunner().id;
  expect(
    rs.mocked(matchEcho).mock.calls.map((call) => call[4]?.executionId),
  ).toEqual([executionId, executionId]);
  expect(
    rs
      .mocked(matchEcho)
      .mock.calls.map(([, ref, current, point]) => [
        ref === image,
        current === image,
        point,
      ]),
  ).toEqual([
    [true, true, { x: 100, y: 95 }],
    [true, true, { x: 710, y: 630 }],
  ]);
  expect(runPlans).toHaveBeenCalledTimes(1);
  expect(tasks[0].output.calls).toMatchObject([
    { field: 'origin', response: { point: { x: 20, y: 40 } } },
    { field: 'destination', response: { point: { x: 50, y: 60 } } },
  ]);
  expect(tasks[0].usages).toEqual([
    {
      name: 'origin',
      usage: { request_id: 'a', total_tokens: 50, intent: 'replay' },
    },
    {
      name: 'destination',
      usage: { request_id: 'b', total_tokens: 70, intent: 'replay' },
    },
  ]);
  expect(tasks[1].param).toEqual({
    origin: { center: [20, 40], description: step().desc },
    destination: { center: [50, 60], description: step().desc },
    start: 'today',
  });
});

it.each([0, 1, 2])(
  'reports drag usage completeness with %i recorded calls',
  async (count) => {
    const { run, session } = setup();
    for (let i = 0; i < 2; i++) {
      rs.mocked(matchEcho).mockResolvedValueOnce({
        status: 'MATCH',
        point: { x: 20, y: 40 },
        usage:
          i < count
            ? {
                prompt_tokens: 4,
                completion_tokens: 1,
                total_tokens: 5,
                time_cost: 12,
              }
            : undefined,
      });
    }
    await run(customDragRoadbook());
    const metrics = collectTestRunReportMetrics({
      executions: [session.getRunner().dump()],
    });
    const status = ['unknown', 'partial', 'complete'][count];
    expect(metrics).toMatchObject({
      modelCallCount: count,
      totalTokens: count * 5,
      collection: {
        status,
        fields: {
          modelCallCount: status,
          totalTokens: status,
          modelTimeMs: status,
        },
      },
    });
  },
);

it('keeps both drag calls and hands off once when the first target misses', async () => {
  const { run, action, runPlans, tasks } = setup();
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'NOT_FOUND', usage: { request_id: 'a' } })
    .mockResolvedValueOnce({
      status: 'MATCH',
      point: { x: 50, y: 60 },
      usage: { request_id: 'b' },
    });
  await run(customDragRoadbook());
  expect(tasks[0].output).toMatchObject({
    calls: [{ field: 'origin' }, { field: 'destination' }],
    miss: 'NOT_FOUND',
  });
  expect(tasks[1].param.replayFallback).toMatchObject({
    stepId: 1,
    reason: 'NOT_FOUND',
  });
  expect(tasks[0].usages?.map(({ usage }) => usage.request_id)).toEqual([
    'a',
    'b',
  ]);
  expect(action).toHaveBeenCalledTimes(1);
  expect(runPlans).not.toHaveBeenCalled();
});

it('propagates a failed drag request even when another target misses', async () => {
  const { run, action, runPlans, tasks } = setup();
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'NOT_FOUND', usage: { request_id: 'a' } })
    .mockRejectedValueOnce(new Error('offline'));
  await expect(run(customDragRoadbook())).rejects.toThrow('offline');
  expect(tasks[0].usages).toMatchObject([
    { name: 'origin', usage: { request_id: 'a' } },
  ]);
  expect(tasks[0].output.calls).toMatchObject([{ field: 'origin' }]);
  expect(tasks[0].output.fallback).toBeUndefined();
  expect(action).not.toHaveBeenCalled();
  expect(runPlans).not.toHaveBeenCalled();
});

it.each(['path-first', 'goal-first'] as const)(
  'numbers both historical drag targets in %s',
  async (fallbackStrategy) => {
    const { run, action, runPlans } = setup();
    rs.mocked(matchEcho)
      .mockResolvedValueOnce({
        status: 'MATCH',
        point: { x: 20, y: 40 },
        clientElapsedMs: 10,
      })
      .mockResolvedValueOnce({ status: 'NOT_FOUND', clientElapsedMs: 10 });
    await run(customDragRoadbook(), { fallbackStrategy });
    expect(runPlans).not.toHaveBeenCalled();
    const { handoffContext } = action.mock.calls[0].at(-1) as {
      handoffContext: { prompt: string; images: { url: string }[] };
    };
    expect(handoffContext.prompt).toMatch(
      /Numbered boxes .*1: origin, 2: destination/,
    );
    expect(handoffContext.prompt).toContain('"start":"today"');
    expect(handoffContext.prompt).not.toMatch(/100,95|710,630/);
    expect(handoffContext.images).toHaveLength(1);
    expect(handoffContext.images[0].url).not.toBe(image);
  },
);

it('reports AI recovery in later handoffs even when the original step matched', async () => {
  const { run, action, session } = setup('unknown');
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'MATCH', point: { x: 10, y: 40 } })
    .mockResolvedValueOnce({ status: 'NOT_FOUND' });
  action.mockImplementationOnce(async (...args) => {
    await session.appendAndRun(
      [
        firstPlan(args),
        {
          type: 'Action Space',
          subType: 'KeyboardPress',
          param: { keyName: 'Enter' },
          executor: async () => {},
        },
      ],
      { allowWhenError: true },
    );
  });
  await run(roadbook());
  const { handoffContext } = action.mock.calls[1].at(-1) as {
    handoffContext: { prompt: string };
  };
  expect(handoffContext.prompt).toMatch(
    /Completed by AI: .*KeyboardPress.*Enter/,
  );
});

it('keeps hook failures terminal', async () => {
  const { run, action } = setup('hook');
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 10, y: 40 },
  });
  await expect(run(roadbook())).rejects.toThrow('action error');
  expect(action).not.toHaveBeenCalled();
});

it('keeps the original failure when the planner fails to recover', async () => {
  const { run, action, tasks } = setup('unknown');
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 15, y: 25 },
  });
  action.mockRejectedValueOnce(new Error('planner failed'));
  await expect(run(roadbook())).rejects.toThrow('planner failed');
  expect(deriveTaskStatus(tasks[1])).toBe('failed');
});

it.each(['planning', 'locate'])(
  'preserves the Step failure if %s setup fails before handoff',
  async (role) => {
    const { run, action, resolveModelRuntime, tasks } = setup();
    rs.mocked(matchEcho).mockResolvedValueOnce({ status: 'NOT_FOUND' });
    resolveModelRuntime.mockImplementation((intent: string) => {
      if (intent === role) throw new Error('Missing model configuration');
    });
    await expect(run(roadbook())).rejects.toThrow(
      'Missing model configuration',
    );
    expect(action).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].output.miss).toBe('NOT_FOUND');
    expect(tasks[0].output.fallback).toBeUndefined();
    expect(tasks[0].errorMessage).toContain('NOT_FOUND');
    expect(deriveTaskStatus(tasks[0])).toBe('failed');
    expect(deriveCaseStatus([{ tasks }])).toBe('failed');
  },
);

it('passes actual AI actions in order without replaying recorded parameters as history', async () => {
  const { run, action, session } = setup();
  const data = roadbook();
  data.steps[0].action = {
    type: 'UnsupportedShortcut',
    param: { keyName: 'Escape' },
  };
  rs.mocked(matchEcho).mockResolvedValueOnce({ status: 'NOT_FOUND' });
  action.mockImplementationOnce(async (...args) => {
    await session.appendAndRun(
      [
        firstPlan(args),
        {
          type: 'Action Space',
          subType: 'Tap',
          param: { locate: { prompt: 'User menu', center: [15, 20] } },
          executor: async () => {},
        },
        {
          type: 'Action Space',
          subType: 'KeyboardPress',
          param: { keyName: 'Enter' },
          executor: async () => {},
        },
      ],
      { allowWhenError: true },
    );
  });
  await run(data);
  const { handoffContext } = action.mock.calls[1].at(-1) as {
    handoffContext: { prompt: string };
  };
  expect(handoffContext.prompt).toMatch(/Tap.*User menu.*KeyboardPress.*Enter/);
  expect(handoffContext.prompt).not.toMatch(
    /UnsupportedShortcut|Escape|center|base64/,
  );
});

it('keeps the handoff goal verbatim and uses plain JSON for action records', async () => {
  const { run, action } = setup();
  const data = roadbook();
  data.task.prompt = '查找价格 < 100 的商品\n点击"收藏"';
  const desc = '选择"价格 < 100"';
  data.steps = [1, 2].map((id) => ({
    ...step(id),
    desc,
    action: { type: 'CustomAction' },
  }));
  await run(data);
  const { handoffContext } = action.mock.calls[1].at(-1) as {
    handoffContext: { prompt: string };
  };
  expect(handoffContext.prompt).toContain(
    `Overall goal (background only): ${data.task.prompt}\n`,
  );
  expect(handoffContext.prompt).toContain(
    JSON.stringify({ step: 1, description: desc, actions: [] }),
  );
  expect(handoffContext.prompt).toContain(
    JSON.stringify({ step: 2, description: desc, action: 'CustomAction' }),
  );
});

it('defaults to path-first, isolates references, and resumes after consecutive handoffs', async () => {
  const { run, action, runPlans, tasks, session } = setup();
  const data = roadbook();
  data.steps = [
    { ...step(8), desc: '打开表单' },
    { ...step(2), desc: '填写姓名' },
    { ...step(4), desc: '提交注册' },
  ];
  rs.mocked(matchEcho)
    .mockResolvedValueOnce({ status: 'NOT_FOUND' })
    .mockResolvedValueOnce({ status: 'AMBIGUOUS' })
    .mockResolvedValueOnce({ status: 'MATCH', point: { x: 8, y: 10 } });
  await run(data, { maxFallbacks: 2 });
  expect(tasks.map((t) => t.subType)).toEqual([
    'Step',
    'Plan',
    'Step',
    'Plan',
    'Step',
    'Tap',
  ]);
  expect(tasks[0].param.fallbackStrategy).toBe('path-first');
  expect(action.mock.calls.map((c) => c[0])).toEqual(['打开表单', '填写姓名']);
  const [first, second] = action.mock.calls.map(
    (c) =>
      (
        c.at(-1) as {
          handoffContext: { prompt: string; images: { url: string }[] };
        }
      ).handoffContext,
  );
  expect(first.prompt).toContain(data.task.prompt);
  expect(first.prompt).not.toMatch(/填写姓名|提交注册/);
  expect(first.images[0].url).toMatch(/^data:image/);
  expect(first.images[0].url).not.toBe(image);
  expect(second.prompt).toContain('Completed by AI:');
  expect(second.prompt).toContain('"actions":[]');
  expect(second.prompt).toContain('打开表单');
  expect(second.prompt).not.toContain('提交注册');
  expect(runPlans).toHaveBeenCalledTimes(1);
  expect(action.mock.calls[1].at(-1)).toMatchObject({ session });
});
it('uses the original image for an unsupported action without targets', async () => {
  const { run, action } = setup();
  const data = roadbook();
  data.steps = [{ ...step(), action: { type: 'CustomAction' } }];
  await run(data);
  expect(action.mock.calls[0].at(-1)).toMatchObject({
    handoffContext: { images: [{ url: image }] },
  });
});
it.each([0, 1])(
  'limits total handoffs to %i and does not tag a blocked step',
  async (maxFallbacks) => {
    const { run, action, tasks, terminalEvents } = setup();
    rs.mocked(matchEcho).mockResolvedValue({ status: 'NOT_FOUND' });
    await expect(run(roadbook(), { maxFallbacks })).rejects.toMatchObject({
      code: 'TASK_EXECUTION_FAILED',
      message: expect.stringContaining('fallback limit reached'),
      task: { subType: 'Error' },
    });
    expect(action).toHaveBeenCalledTimes(maxFallbacks);
    expect(tasks.at(-1)).toMatchObject({
      type: 'Action Space',
      subType: 'Error',
      status: 'failed',
      errorMessage: expect.stringContaining('fallback limit reached'),
    });
    expect(tasks.at(-2)?.output?.miss).toBe('NOT_FOUND');
    expect(tasks.at(-2)?.errorMessage).toContain('NOT_FOUND');
    expect(tasks.filter((task) => task.param?.replayFallback)).toHaveLength(
      maxFallbacks,
    );
    expect(terminalEvents).toEqual(
      maxFallbacks === 0
        ? ['Step:error', 'Error:error']
        : ['Step:error', 'Plan:finish', 'Step:error', 'Error:error'],
    );
  },
);
it('keeps a matched Step successful when an action fails at the fallback limit', async () => {
  const { run, action, tasks, terminalEvents } = setup('unknown');
  rs.mocked(matchEcho).mockResolvedValueOnce({
    status: 'MATCH',
    point: { x: 8, y: 10 },
  });
  await expect(run(roadbook(), { maxFallbacks: 0 })).rejects.toMatchObject({
    code: 'TASK_EXECUTION_FAILED',
    message: expect.stringContaining('fallback limit reached'),
    task: { subType: 'Error' },
  });
  expect(action).not.toHaveBeenCalled();
  expect(terminalEvents).toEqual(['Step:finish', 'Tap:error', 'Error:error']);
  expect(tasks[2]).toMatchObject({
    subType: 'Error',
    status: 'failed',
    errorMessage: expect.stringContaining(
      'Step 1 requires another fallback (ACTION_FAILED)',
    ),
  });
  expect(tasks[0].status).toBe('finished');
  expect(tasks[0].error).toBeUndefined();
  expect(tasks[0].hitBy?.from).toBe('Replay');
  expect(tasks[0].output.fallback).toBeUndefined();
  expect(tasks[1].status).toBe('failed');
  expect(tasks[1].errorMessage).toBe('action error');
});
it.each([undefined, 'qwen3-vl'])(
  'requires an explicit Echo family before Replay dispatch (%j)',
  async (family) => {
    const { run, tasks } = setup(
      undefined,
      family ? { MIDSCENE_REPLAY_MODEL_FAMILY: family } : {},
    );
    await expect(run(roadbook())).rejects.toThrow(
      'MIDSCENE_REPLAY_MODEL_FAMILY=echo',
    );
    expect(tasks).toHaveLength(0);
  },
);

it('rejects invalid options before dispatch', async () => {
  const { run, tasks } = setup();
  for (const maxFallbacks of [-1, 0.5, Number.POSITIVE_INFINITY, Number.NaN])
    await expect(run(roadbook(), { maxFallbacks })).rejects.toThrow(
      'maxFallbacks',
    );
  await expect(
    run(roadbook(), { fallbackStrategy: 'bad' as never }),
  ).rejects.toThrow('fallbackStrategy');
  expect(tasks).toHaveLength(0);
});
