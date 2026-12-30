import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Agent, typeStr } from '@/agent';
import { getMidsceneLocationSchema } from '@/ai-model';
import { standardPlan } from '@/ai-model/workflows/planning';
import * as planningActual from '@/ai-model/workflows/planning' with {
  rstest: 'importActual',
};
import {
  type AbstractInterface,
  actionInputParamSchema,
  defineAction,
} from '@/device';
import { deriveTaskStatus } from '@/dump/task-status';
import {
  loadReplayBook,
  parseReplayBookYaml,
  stringifyReplayBookYaml,
} from '@/replay-book';
import { collectReportSummary } from '@/report-stats';
import { ScreenshotItem } from '@/screenshot-item';
import type { DeviceAction } from '@/types';
import { afterEach, beforeAll, describe, expect, it, rs } from '@rstest/core';
import yaml from 'js-yaml';
import sharp from 'sharp';
import { z } from 'zod';

rs.mock('@/ai-model/workflows/planning', () => ({
  ...planningActual,
  standardPlan: rs.fn(),
}));

let pngBuffer200x160: Buffer;
let pngDataUrl200x160: string;

beforeAll(async () => {
  pngBuffer200x160 = await sharp({
    create: {
      width: 200,
      height: 160,
      channels: 4,
      background: { r: 245, g: 247, b: 250, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  pngDataUrl200x160 = `data:image/png;base64,${pngBuffer200x160.toString('base64')}`;
});

const tempDirs: string[] = [];
async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'midscene-replaybook-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  rs.unstubAllGlobals();
  rs.unstubAllEnvs();
  rs.clearAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

interface FixtureOptions {
  includeDragStep?: boolean;
  includeSleepStep?: boolean;
  omitEchoForFrame2?: boolean;
}

async function writeReplayBookFixture(options: FixtureOptions = {}) {
  const root = await createTempDir();
  const framesDir = path.join(root, 'frames');
  await mkdir(framesDir, { recursive: true });

  await writeFile(path.join(framesDir, 'frame-01.png'), pngBuffer200x160);
  await writeFile(path.join(framesDir, 'frame-02.png'), pngBuffer200x160);
  await writeFile(path.join(framesDir, 'frame-03.png'), pngBuffer200x160);

  const baseEcho: Record<string, unknown> = {
    './frames/frame-01.png': {
      points: {
        '80,40': {
          query: {
            bbox: { x: 30, y: 28, width: 120, height: 24 },
            control_type: 'input',
          },
        },
      },
    },
    ...(options.omitEchoForFrame2
      ? {}
      : {
          './frames/frame-02.png': {
            points: {
              '48,110': {
                desc: '“用户协议”左侧的复选框',
                query: {
                  bbox: { x: 40, y: 102, width: 16, height: 16 },
                  control_type: 'checkbox',
                },
                references: [
                  {
                    bbox: { x: 64, y: 98, width: 96, height: 24 },
                    control_type: 'text',
                    target_is: ['same_row', 'left_of'],
                  },
                ],
              },
              ...(options.includeDragStep
                ? {
                    '30,60': {
                      desc: '滑块起点',
                      query: {
                        bbox: { x: 20, y: 50, width: 20, height: 20 },
                        control_type: 'slider',
                      },
                    },
                    '150,60': {
                      query: {
                        bbox: { x: 140, y: 50, width: 20, height: 20 },
                        control_type: 'icon',
                      },
                    },
                  }
                : {}),
            },
          },
        }),
  };

  const steps: Record<string, unknown>[] = [
    {
      action: 'Input',
      desc: 'human-only note',
      param: {
        locate: [80, 40],
        value: '13800138000',
      },
      frames: {
        before: './frames/frame-01.png',
        after: './frames/frame-02.png',
      },
    },
    {
      action: 'Tap',
      param: {
        locate: [48, 110],
      },
      frames: {
        before: './frames/frame-02.png',
        after: './frames/frame-03.png',
      },
    },
  ];

  if (options.includeDragStep) {
    steps.push({
      action: 'DragAndDrop',
      param: {
        from: [30, 60],
        to: [150, 60],
      },
      frames: {
        before: './frames/frame-02.png',
        after: './frames/frame-03.png',
      },
    });
  }

  if (options.includeSleepStep) {
    steps.push({
      action: 'Sleep',
      param: {
        timeMs: 5,
      },
      frames: {
        before: './frames/frame-03.png',
        after: './frames/frame-03.png',
      },
    });
  }

  const replayFilePath = path.join(root, 'registration.replay.yaml');
  await writeFile(
    replayFilePath,
    yaml.dump({
      schemaVersion: 1,
      title: '拾光账号注册',
      instruction: '注册一个测试账号并提交表单',
      steps,
      echo: baseEcho,
    }),
    'utf8',
  );

  return { root, replayFilePath, baseEcho };
}

interface FakeAgentHooks {
  onTap?: () => Promise<void>;
  beforeInvokeAction?: AbstractInterface['beforeInvokeAction'];
  afterInvokeAction?: AbstractInterface['afterInvokeAction'];
  waitForActionReady?: () => Promise<void>;
}

function createFakeAgent(
  modelOverrides: Record<string, string | number> = {},
  hooks: FakeAgentHooks = {},
) {
  const executedCalls: Array<{ action: string; param: unknown }> = [];

  const tapAction = defineAction({
    name: 'Tap',
    description: 'Tap element',
    paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
    call: async (param) => {
      await hooks.onTap?.();
      const locate = param.locate as unknown as {
        center: [number, number];
        description: string;
      };
      executedCalls.push({
        action: 'Tap',
        param: { center: locate.center, desc: locate.description },
      });
    },
  });

  const inputAction = defineAction({
    name: 'Input',
    description: 'Input text',
    paramSchema: actionInputParamSchema,
    call: async (param) => {
      executedCalls.push({
        action: 'Input',
        param: {
          center: (param.locate as unknown as { center?: [number, number] })
            ?.center,
          value: param.value,
        },
      });
    },
  });

  const dragAction = defineAction({
    name: 'DragAndDrop',
    description: 'Drag and drop',
    paramSchema: z.object({
      from: getMidsceneLocationSchema(),
      to: getMidsceneLocationSchema(),
    }),
    call: async (param) => {
      const from = param.from as unknown as { center: [number, number] };
      const to = param.to as unknown as { center: [number, number] };
      executedCalls.push({
        action: 'DragAndDrop',
        param: {
          from: from.center,
          to: to.center,
        },
      });
    },
  });

  const sleepAction: DeviceAction<{ timeMs: number }> = {
    name: 'Sleep',
    description: 'Sleep for test',
    call: async (param) => {
      executedCalls.push({ action: 'Sleep', param });
    },
  };

  const fakeInterface: AbstractInterface = {
    interfaceType: 'puppeteer',
    screenshotBase64: async () => pngDataUrl200x160,
    size: async () => ({ width: 200, height: 160 }),
    actionSpace: () => [tapAction, inputAction, dragAction, sleepAction],
    beforeInvokeAction: hooks.beforeInvokeAction,
    afterInvokeAction: hooks.afterInvokeAction,
    getContext: async () => ({
      screenshot: ScreenshotItem.create(pngDataUrl200x160, Date.now()),
      shotSize: { width: 200, height: 160 },
      shrunkShotToLogicalRatio: 1,
    }),
  };

  const agent = new Agent(fakeInterface, {
    generateReport: false,
    autoPrintReportMsg: false,
    waitAfterAction: 0,
    waitForActionReady: hooks.waitForActionReady,
    modelConfig: {
      MIDSCENE_MODEL_NAME: 'planner-vlm',
      MIDSCENE_MODEL_BASE_URL: 'https://planner.invalid/v1',
      MIDSCENE_MODEL_API_KEY: 'planner-key',
      MIDSCENE_MODEL_FAMILY: 'qwen3-vl',
      MIDSCENE_REPLAY_LOCATE_MODEL_NAME: 'midscene-echo-v26.3.ds2.clean',
      MIDSCENE_REPLAY_LOCATE_MODEL_BASE_URL: 'https://echo.invalid/v1',
      MIDSCENE_REPLAY_LOCATE_MODEL_API_KEY: 'echo-key',
      MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY: 'midscene-echo',
      MIDSCENE_REPLAY_LOCATE_MODEL_RETRY_INTERVAL: 1,
      ...modelOverrides,
    },
  });

  return { agent, executedCalls, getMidsceneLocationSchema };
}

function echoChatCompletionResponse(
  payload: Record<string, unknown>,
  tokens = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
) {
  return Response.json({
    id: `echo-req-${Math.random().toString(36).slice(2)}`,
    model: 'midscene-echo-v26.3.ds2.clean',
    choices: [
      {
        message: {
          content: JSON.stringify(payload),
        },
      },
    ],
    usage: tokens,
  });
}

describe('ReplayBook YAML parsing and loading', () => {
  it('parses .replay.yaml and rejects missing title/instruction, legacy meta/task, duplicate echo keys, or path traversal', async () => {
    expect(() =>
      parseReplayBookYaml(`
schemaVersion: 1
meta:
  title: Legacy meta rejected
task:
  prompt: Do something
steps:
  - action: Sleep
    frames:
      before: ./a.png
      after: ./a.png
`),
    ).toThrow('Invalid ReplayBook');

    expect(() =>
      parseReplayBookYaml(`
schemaVersion: 1
title: Missing instruction rejected
steps:
  - action: Sleep
    frames:
      before: ./a.png
      after: ./a.png
`),
    ).toThrow('instruction');

    expect(() =>
      parseReplayBookYaml(`
schemaVersion: 1
title: Legacy flat before/after rejected
instruction: Do something
steps:
  - action: Sleep
    before: ./a.png
    after: ./a.png
`),
    ).toThrow('Invalid ReplayBook');

    const { root, replayFilePath, baseEcho } = await writeReplayBookFixture();
    const { book } = await loadReplayBook(replayFilePath);
    expect(book.title).toBe('拾光账号注册');
    expect(book.instruction).toBe('注册一个测试账号并提交表单');
    expect(book.steps[0].desc).toBe('human-only note');
    expect(book.steps[0].frames).toEqual({
      before: './frames/frame-01.png',
      after: './frames/frame-02.png',
    });
    expect(book.steps[1].desc).toBeUndefined();

    const dumpedYaml = stringifyReplayBookYaml({
      ...book,
      steps: [
        {
          ...book.steps[0],
          param: { locate: [80, 40], value: '007890' },
        },
        ...book.steps.slice(1),
      ],
    });
    expect(dumpedYaml).toContain('y: 28');
    expect(dumpedYaml).not.toContain("'y':");
    expect(parseReplayBookYaml(dumpedYaml).steps[0].param?.value).toBe(
      '007890',
    );

    const duplicateEchoFile = path.join(root, 'dup-echo.replay.yaml');
    await writeFile(
      duplicateEchoFile,
      yaml.dump({
        schemaVersion: 1,
        title: 'Dup Echo',
        instruction: 'Reject duplicate normalized frame keys',
        steps: [
          {
            action: 'Sleep',
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-01.png',
            },
          },
        ],
        echo: {
          './frames/frame-01.png': baseEcho['./frames/frame-01.png'],
          'frames/frame-01.png': baseEcho['./frames/frame-01.png'],
        },
      }),
      'utf8',
    );
    await expect(loadReplayBook(duplicateEchoFile)).rejects.toThrow(
      'Duplicate ReplayBook echo frame entry',
    );

    const traversalFile = path.join(root, 'bad.replay.yaml');
    await writeFile(
      traversalFile,
      yaml.dump({
        schemaVersion: 1,
        title: 'Bad',
        instruction: 'Escape',
        steps: [
          {
            action: 'Sleep',
            frames: {
              before: '../outside.png',
              after: './frames/frame-01.png',
            },
          },
        ],
      }),
      'utf8',
    );
    await expect(loadReplayBook(traversalFile)).rejects.toThrow(
      'must stay within',
    );

    const echoTraversalFile = path.join(root, 'bad-echo.replay.yaml');
    await writeFile(
      echoTraversalFile,
      yaml.dump({
        schemaVersion: 1,
        title: 'Bad Echo',
        instruction: 'Escape via echo key',
        steps: [
          {
            action: 'Sleep',
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-01.png',
            },
          },
        ],
        echo: {
          '../outside.png': baseEcho['./frames/frame-01.png'],
        },
      }),
      'utf8',
    );
    await expect(loadReplayBook(echoTraversalFile)).rejects.toThrow(
      'must stay within',
    );
  });

  it('checks points and boxes against the actual frame dimensions', async () => {
    const { root } = await writeReplayBookFixture();
    for (const [key, x] of [
      ['200,0', 0],
      ['0,0', 200],
    ] as const) {
      const outOfBoundsPath = path.join(root, 'oob.replay.yaml');
      await writeFile(
        outOfBoundsPath,
        yaml.dump({
          schemaVersion: 1,
          title: 'Out of bounds',
          instruction: 'Check frame dimensions',
          steps: [
            {
              action: 'Sleep',
              frames: {
                before: './frames/frame-01.png',
                after: './frames/frame-01.png',
              },
            },
          ],
          echo: {
            './frames/frame-01.png': {
              points: {
                [key]: {
                  query: {
                    bbox: { x, y: 0, width: 1, height: 1 },
                    control_type: 'icon',
                  },
                },
              },
            },
          },
        }),
        'utf8',
      );
      await expect(loadReplayBook(outOfBoundsPath)).rejects.toThrow(
        'outside image bounds',
      );
    }
  });
});

describe('Agent._replay execution with @midscene/echo', () => {
  it('replays Input, Tap, DragAndDrop, and Sleep via Echo without calling VLM planning or locate', async () => {
    const { replayFilePath } = await writeReplayBookFixture({
      includeDragStep: true,
      includeSleepStep: true,
    });
    const { agent, executedCalls } = createFakeAgent();

    const echoRequests: Array<Record<string, unknown>> = [];
    const fetchMock = rs.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      const textPayload = JSON.parse(body.messages[0].content[2].text);
      echoRequests.push(textPayload);

      const queryBbox = textPayload.query.bbox as {
        x: number;
        y: number;
        width: number;
        height: number;
      };
      // Shift matched coordinates by (+10, +5) to prove Replay uses Echo's live output, not historical coordinates.
      const matchedPoint = {
        x: queryBbox.x + 10,
        y: queryBbox.y + 5,
      };
      return echoChatCompletionResponse({
        status: 'MATCH',
        point: matchedPoint,
        bbox: { ...queryBbox, x: queryBbox.x + 10, y: queryBbox.y + 5 },
        matches: [
          {
            bbox: { ...queryBbox, x: queryBbox.x + 10, y: queryBbox.y + 5 },
            point: matchedPoint,
            state_changed: false,
            id_score: 0.98,
            state_score: 0.01,
          },
        ],
        image_sizes: {
          reference: { width: 200, height: 160 },
          current: { width: 200, height: 160 },
        },
      });
    });
    rs.stubGlobal('fetch', fetchMock);

    await agent._replay(replayFilePath, { selfHealing: false });

    expect(standardPlan).not.toHaveBeenCalled();
    // 1 target (Input) + 1 target (Tap) + 2 targets (DragAndDrop) = 4 Echo requests; 0 for Sleep.
    expect(echoRequests).toHaveLength(4);
    expect(echoRequests[1].references).toEqual([
      {
        bbox: { x: 64, y: 98, width: 96, height: 24 },
        control_type: 'text',
        target_is: ['same_row', 'left_of'],
      },
    ]);

    expect(executedCalls).toEqual([
      {
        action: 'Input',
        param: { center: [40, 33], value: '13800138000' },
      },
      {
        action: 'Tap',
        param: { center: [50, 107], desc: '“用户协议”左侧的复选框' },
      },
      {
        action: 'DragAndDrop',
        param: { from: [30, 55], to: [150, 55] },
      },
      {
        action: 'Sleep',
        param: { timeMs: 5 },
      },
    ]);

    // 4 Echo calls * 15 tokens each = 60 tokens recorded in Agent metrics and Report summary.
    expect(agent.dump.executions[0].name).toBe('Replay - 拾光账号注册');
    expect(agent.metrics.totalTokens).toBe(60);
    expect(agent.metrics.byIntent['replay-locate']?.calls).toBe(4);
    expect(collectReportSummary(agent.dump).timing.modelCallCount).toBe(4);
    const stepTasks = agent.dump.executions[0].tasks.filter(
      (task) => task.type === 'Planning' && task.subType === 'Step',
    );
    expect(stepTasks.map(typeStr)).toEqual([
      'Step 1',
      'Step 2',
      'Step 3',
      'Step 4',
    ]);
    expect(stepTasks[1]?.output?.calls?.[0]?.references).toEqual([
      {
        bbox: { x: 64, y: 98, width: 96, height: 24 },
        control_type: 'text',
        target_is: ['same_row', 'left_of'],
      },
    ]);
  });

  it('treats multiple Echo matches (matches.length > 1) as AMBIGUOUS_MATCH and heals current step in step mode', async () => {
    const { replayFilePath } = await writeReplayBookFixture();
    const { agent, executedCalls } = createFakeAgent();

    let echoCallIndex = 0;
    rs.stubGlobal('fetch', async () => {
      echoCallIndex += 1;
      if (echoCallIndex === 1) {
        // Step 1 matches uniquely
        return echoChatCompletionResponse({
          status: 'MATCH',
          point: { x: 90, y: 42 },
          bbox: { x: 30, y: 28, width: 120, height: 24 },
          matches: [
            {
              bbox: { x: 30, y: 28, width: 120, height: 24 },
              point: { x: 90, y: 42 },
              state_changed: false,
              id_score: 0.99,
              state_score: 0.01,
            },
          ],
        });
      }
      // Step 2 returns two identical checkboxes -> AMBIGUOUS_MATCH
      return echoChatCompletionResponse({
        status: 'MATCH',
        point: { x: 48, y: 110 },
        bbox: { x: 40, y: 102, width: 16, height: 16 },
        matches: [
          {
            bbox: { x: 40, y: 102, width: 16, height: 16 },
            point: { x: 48, y: 110 },
            state_changed: false,
            id_score: 0.95,
            state_score: 0.01,
          },
          {
            bbox: { x: 40, y: 132, width: 16, height: 16 },
            point: { x: 48, y: 140 },
            state_changed: false,
            id_score: 0.95,
            state_score: 0.01,
          },
        ],
      });
    });

    rs.mocked(standardPlan).mockResolvedValueOnce({
      actions: [
        {
          type: 'Sleep',
          param: { timeMs: 1 },
          thought: 'Recovered step 2 via planner',
        },
      ],
      shouldContinuePlanning: false,
      log: 'Completed step 2 via AI self-healing',
    });

    await agent._replay(replayFilePath, {
      selfHealing: 'step',
      selfHealingLimit: 1,
    });

    expect(standardPlan).toHaveBeenCalledOnce();
    const planTask = agent.dump.executions[0].tasks.find(
      (task) => task.type === 'Planning' && task.subType === 'Plan',
    );
    expect(planTask?.param?.replaySelfHealing).toEqual({
      stepId: 2,
      reason: 'AMBIGUOUS_MATCH',
      actionState: 'not executed',
    });
    const planCallArg = rs.mocked(standardPlan).mock.calls[0][0];
    expect(planCallArg.text).toContain('<handoff_context>');
    expect(planCallArg.text).toContain(
      'Overall goal (background only): 注册一个测试账号并提交表单',
    );
    expect(planCallArg.text).toContain('reason: AMBIGUOUS_MATCH');
    expect(planCallArg.text).toContain('“用户协议”左侧的复选框');

    expect(executedCalls).toEqual([
      {
        action: 'Input',
        param: { center: [90, 42], value: '13800138000' },
      },
      {
        action: 'Sleep',
        param: { timeMs: 1 },
      },
    ]);
  });

  it('hands off the entire remaining task in task mode when NOT_FOUND occurs', async () => {
    const { replayFilePath } = await writeReplayBookFixture();
    const { agent, executedCalls } = createFakeAgent();

    const fetchMock = rs.fn(async () =>
      echoChatCompletionResponse({
        status: 'NOT_FOUND',
        point: null,
        bbox: null,
        matches: [],
      }),
    );
    rs.stubGlobal('fetch', fetchMock);

    rs.mocked(standardPlan).mockResolvedValueOnce({
      actions: [
        {
          type: 'Sleep',
          param: { timeMs: 2 },
          thought: 'Finish full task directly',
        },
      ],
      shouldContinuePlanning: false,
      log: 'Goal completed by AI',
    });

    await agent._replay(replayFilePath, {
      selfHealing: 'task',
    });

    // Step 1 missed and task mode took over, so Step 2 never called Echo.
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(standardPlan).toHaveBeenCalledOnce();
    const planInstruction = rs.mocked(standardPlan).mock.calls[0][0].text;
    expect(planInstruction).toContain('注册一个测试账号并提交表单');
    expect(planInstruction).toContain('Remaining reference actions');
    expect(planInstruction).toContain('input');
    expect(planInstruction).not.toContain('human-only note');
    expect(planInstruction).not.toContain('undefined');
    expect(executedCalls).toEqual([{ action: 'Sleep', param: { timeMs: 2 } }]);
  });

  it('fails immediately without invoking planner when selfHealing is false or selfHealingLimit is exceeded', async () => {
    const { replayFilePath } = await writeReplayBookFixture();
    const { agent } = createFakeAgent();

    const fetchMock = rs.fn(async () =>
      echoChatCompletionResponse({
        status: 'NOT_FOUND',
        point: null,
        bbox: null,
        matches: [],
      }),
    );
    rs.stubGlobal('fetch', fetchMock);

    await expect(
      agent._replay(replayFilePath, { selfHealing: false }),
    ).rejects.toThrow('Replay step 1: Echo returned NOT_FOUND for locate');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(standardPlan).not.toHaveBeenCalled();

    await expect(
      agent._replay(replayFilePath, { selfHealingLimit: 0 }),
    ).rejects.toThrow('Replay self-healing limit reached (0/0)');
    expect(standardPlan).not.toHaveBeenCalled();

    await expect(
      agent._replay(replayFilePath, {
        selfHealing: 'path-first' as never,
      }),
    ).rejects.toThrow('Invalid selfHealing: expected step, task, or false');

    await expect(
      agent._replay(replayFilePath, { selfHealingLimit: -1 }),
    ).rejects.toThrow('selfHealingLimit must be a non-negative integer');
  });

  it('fails fast before hitting Echo when echo annotations are missing, point is absent despite falling inside a BBox, or modelFamily is wrong', async () => {
    const { root, replayFilePath, baseEcho } = await writeReplayBookFixture({
      omitEchoForFrame2: true,
    });
    const { agent } = createFakeAgent();
    const fetchMock = rs.fn();
    rs.stubGlobal('fetch', fetchMock);

    await expect(agent._replay(replayFilePath)).rejects.toThrow(
      'requires Echo annotations for "./frames/frame-02.png" in ReplayBook echo',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const missReplayPath = path.join(root, 'miss-point.replay.yaml');
    await writeFile(
      missReplayPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Miss',
        instruction: 'Click uncompiled point',
        steps: [
          {
            action: 'Tap',
            param: { locate: [81, 40] },
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-02.png',
            },
          },
        ],
        echo: {
          './frames/frame-01.png': baseEcho['./frames/frame-01.png'],
        },
      }),
      'utf8',
    );
    await expect(agent._replay(missReplayPath)).rejects.toThrow(
      'missing precompiled point "81,40"',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const { agent: wrongFamilyAgent } = createFakeAgent({
      MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY: 'qwen3-vl',
    });
    await expect(wrongFamilyAgent._replay(replayFilePath)).rejects.toThrow(
      'MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY=midscene-echo',
    );

    // Fails fast at entry on non-api-key authMode even when Step 1 is a targetless Sleep step.
    const sleepFirstPath = path.join(root, 'sleep-first.replay.yaml');
    await writeFile(
      sleepFirstPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Sleep first',
        instruction: 'Sleep before tap',
        steps: [
          {
            action: 'Sleep',
            param: { timeMs: 1 },
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-01.png',
            },
          },
        ],
      }),
      'utf8',
    );
    const { agent: wrongAuthAgent, executedCalls: wrongAuthCalls } =
      createFakeAgent();
    const originalGetConfig = wrongAuthAgent.modelConfigManager.getModelConfig;
    rs.spyOn(
      wrongAuthAgent.modelConfigManager,
      'getModelConfig',
    ).mockImplementation((intent) => {
      const cfg = originalGetConfig.call(
        wrongAuthAgent.modelConfigManager,
        intent,
      );
      return intent === 'replay-locate' ? { ...cfg, authMode: 'siwc' } : cfg;
    });
    await expect(wrongAuthAgent._replay(sleepFirstPath)).rejects.toThrow(
      'Echo only supports API key authentication',
    );
    expect(wrongAuthCalls).toHaveLength(0);
    expect(wrongAuthAgent.dump.executions).toHaveLength(0);
  });

  it('validates Echo match coordinates against actual current screenshot bounds instead of server image_sizes', async () => {
    const { replayFilePath } = await writeReplayBookFixture();
    const { agent, executedCalls } = createFakeAgent();

    for (const serverImageSizes of [
      undefined,
      {
        reference: { width: 4000, height: 4000 },
        current: { width: 4000, height: 4000 },
      },
    ]) {
      rs.stubGlobal('fetch', async () =>
        echoChatCompletionResponse({
          status: 'MATCH',
          // Current screenshot is 200x160; x=200 is out of bounds regardless of server image_sizes.
          point: { x: 200, y: 40 },
          bbox: { x: 180, y: 28, width: 40, height: 24 },
          matches: [
            {
              bbox: { x: 180, y: 28, width: 40, height: 24 },
              point: { x: 200, y: 40 },
              state_changed: false,
              id_score: 0.99,
              state_score: 0.01,
            },
          ],
          ...(serverImageSizes ? { image_sizes: serverImageSizes } : {}),
        }),
      );

      await expect(agent._replay(replayFilePath)).rejects.toThrow(
        'outside image bounds (200x160)',
      );
      expect(executedCalls).toHaveLength(0);
      expect(standardPlan).not.toHaveBeenCalled();
    }
  });

  it('recovers from an interrupted device action with ACTION_FAILED and records AI recovery in subsequent handoffs', async () => {
    const { root, baseEcho } = await writeReplayBookFixture();
    const threeStepPath = path.join(root, 'three-steps.replay.yaml');
    await writeFile(
      threeStepPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Three steps',
        instruction: '点击协议并继续提交',
        steps: [
          {
            action: 'Tap',
            param: { locate: [48, 110] },
            frames: {
              before: './frames/frame-02.png',
              after: './frames/frame-03.png',
            },
          },
          {
            action: 'Input',
            param: { locate: [80, 40], value: '13800138000' },
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-02.png',
            },
          },
          {
            action: 'Sleep',
            param: { timeMs: 1 },
            frames: {
              before: './frames/frame-03.png',
              after: './frames/frame-03.png',
            },
          },
        ],
        echo: baseEcho,
      }),
      'utf8',
    );

    let tapAttempts = 0;
    const { agent, executedCalls } = createFakeAgent(
      {},
      {
        onTap: async () => {
          tapAttempts += 1;
          if (tapAttempts === 1) {
            throw new Error('element obscured mid-tap');
          }
        },
      },
    );

    let echoCalls = 0;
    rs.stubGlobal('fetch', async () => {
      echoCalls += 1;
      if (echoCalls === 1) {
        return echoChatCompletionResponse({
          status: 'MATCH',
          point: { x: 48, y: 110 },
          bbox: { x: 40, y: 102, width: 16, height: 16 },
          matches: [
            {
              bbox: { x: 40, y: 102, width: 16, height: 16 },
              point: { x: 48, y: 110 },
              state_changed: false,
              id_score: 0.99,
              state_score: 0.01,
            },
          ],
        });
      }
      return echoChatCompletionResponse({
        status: 'NOT_FOUND',
        point: null,
        bbox: null,
        matches: [],
      });
    });

    rs.mocked(standardPlan)
      .mockResolvedValueOnce({
        actions: [
          {
            type: 'Sleep',
            param: { timeMs: 3 },
            thought: 'Dismiss overlay and complete step 1',
          },
        ],
        shouldContinuePlanning: false,
        log: 'Healed interrupted tap',
      })
      .mockResolvedValueOnce({
        actions: [
          {
            type: 'Sleep',
            param: { timeMs: 4 },
            thought: 'Complete step 2 input',
          },
        ],
        shouldContinuePlanning: false,
        log: 'Healed step 2',
      });

    await agent._replay(threeStepPath, {
      selfHealing: 'step',
      selfHealingLimit: 2,
    });

    expect(standardPlan).toHaveBeenCalledTimes(2);
    const firstHandoffText = rs.mocked(standardPlan).mock.calls[0][0].text;
    expect(firstHandoffText).toContain(
      'Interrupted action (execution unknown; reason: ACTION_FAILED):',
    );
    const secondHandoffText = rs.mocked(standardPlan).mock.calls[1][0].text;
    // Step 1 matched Echo initially, but because its Tap failed and AI healed it,
    // Step 2's handoff must report Step 1 as Completed by AI rather than a replay Tap.
    expect(secondHandoffText).toContain('Completed by AI:');
    expect(secondHandoffText).toContain('"action":"Sleep"');
    expect(secondHandoffText).toContain('"timeMs":3');

    const tasks = agent.dump.executions[0].tasks;
    expect(tasks[0]).toMatchObject({
      subType: 'Step',
      status: 'finished',
      hitBy: { from: 'Replay' },
    });
    expect(tasks[1]).toMatchObject({
      subType: 'Tap',
      status: 'failed',
    });
    expect(tasks[2]?.param?.replaySelfHealing).toEqual({
      stepId: 1,
      reason: 'ACTION_FAILED',
      actionState: 'execution unknown',
    });
    expect(executedCalls).toEqual([
      { action: 'Sleep', param: { timeMs: 3 } },
      { action: 'Sleep', param: { timeMs: 4 } },
      { action: 'Sleep', param: { timeMs: 1 } },
    ]);
  });

  it('propagates readiness, hook, abort, and closed-target failures without self-healing or repeating completed actions', async () => {
    const { root, baseEcho } = await writeReplayBookFixture();
    const singleTapPath = path.join(root, 'single-tap.replay.yaml');
    await writeFile(
      singleTapPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Single tap',
        instruction: 'Tap agreement',
        steps: [
          {
            action: 'Tap',
            param: { locate: [48, 110] },
            frames: {
              before: './frames/frame-02.png',
              after: './frames/frame-03.png',
            },
          },
        ],
        echo: {
          './frames/frame-02.png': baseEcho['./frames/frame-02.png'],
        },
      }),
      'utf8',
    );

    rs.stubGlobal('fetch', async () =>
      echoChatCompletionResponse({
        status: 'MATCH',
        point: { x: 48, y: 110 },
        bbox: { x: 40, y: 102, width: 16, height: 16 },
        matches: [
          {
            bbox: { x: 40, y: 102, width: 16, height: 16 },
            point: { x: 48, y: 110 },
            state_changed: false,
            id_score: 0.99,
            state_score: 0.01,
          },
        ],
      }),
    );

    // 1. Custom waitForActionReady failure after Tap already completed -> never repeats Tap!
    const { agent: readinessAgent, executedCalls: readinessCalls } =
      createFakeAgent(
        {},
        {
          waitForActionReady: async () => {
            throw new Error('loading indicator still visible');
          },
        },
      );
    await expect(readinessAgent._replay(singleTapPath)).rejects.toThrow(
      'loading indicator still visible',
    );
    expect(readinessCalls).toHaveLength(1);
    expect(standardPlan).not.toHaveBeenCalled();

    // 2. beforeInvokeAction hook failure -> terminal, action not called, no planner fallback.
    const { agent: beforeHookAgent, executedCalls: beforeHookCalls } =
      createFakeAgent(
        {},
        {
          beforeInvokeAction: async () => {
            throw new Error('beforeInvokeAction failed');
          },
        },
      );
    await expect(beforeHookAgent._replay(singleTapPath)).rejects.toThrow(
      'beforeInvokeAction failed',
    );
    expect(beforeHookCalls).toHaveLength(0);
    expect(standardPlan).not.toHaveBeenCalled();

    // 3. afterInvokeAction hook failure -> terminal, action called once, no planner fallback.
    const { agent: afterHookAgent, executedCalls: afterHookCalls } =
      createFakeAgent(
        {},
        {
          afterInvokeAction: async () => {
            throw new Error('afterInvokeAction failed');
          },
        },
      );
    await expect(afterHookAgent._replay(singleTapPath)).rejects.toThrow(
      'afterInvokeAction failed',
    );
    expect(afterHookCalls).toHaveLength(1);
    expect(standardPlan).not.toHaveBeenCalled();

    // 4. Target closed / AbortError during action -> terminal, never triggers self-healing.
    for (const fatalError of [
      Object.assign(new Error('operation aborted'), { name: 'AbortError' }),
      new Error('Target page, context or browser has been closed'),
    ]) {
      const { agent: fatalAgent } = createFakeAgent(
        {},
        {
          onTap: async () => {
            throw fatalError;
          },
        },
      );
      await expect(fatalAgent._replay(singleTapPath)).rejects.toThrow(
        fatalError.message,
      );
      expect(standardPlan).not.toHaveBeenCalled();
    }
  });

  it('matches multi-target DragAndDrop concurrently in schema order, propagates sibling network errors, and numbers targets on handoff', async () => {
    const { root, baseEcho } = await writeReplayBookFixture({
      includeDragStep: true,
    });
    const dragOnlyPath = path.join(root, 'drag-only.replay.yaml');
    await writeFile(
      dragOnlyPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Drag only',
        instruction: '拖动滑块完成验证',
        steps: [
          {
            action: 'DragAndDrop',
            param: { from: [30, 60], to: [150, 60] },
            frames: {
              before: './frames/frame-02.png',
              after: './frames/frame-03.png',
            },
          },
        ],
        echo: {
          './frames/frame-02.png': baseEcho['./frames/frame-02.png'],
        },
      }),
      'utf8',
    );

    // 1. Destination (`to`) finishes before origin (`from`), yet `output.calls` preserves schema order ['from', 'to'].
    const completionOrder: string[] = [];
    let callIdx = 0;
    rs.stubGlobal('fetch', async () => {
      callIdx += 1;
      if (callIdx === 1) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        completionOrder.push('from');
        return echoChatCompletionResponse({
          status: 'MATCH',
          point: { x: 32, y: 61 },
          bbox: { x: 22, y: 51, width: 20, height: 20 },
          matches: [
            {
              bbox: { x: 22, y: 51, width: 20, height: 20 },
              point: { x: 32, y: 61 },
              state_changed: false,
              id_score: 0.98,
              state_score: 0.01,
            },
          ],
        });
      }
      completionOrder.push('to');
      return echoChatCompletionResponse({
        status: 'MATCH',
        point: { x: 152, y: 61 },
        bbox: { x: 142, y: 51, width: 20, height: 20 },
        matches: [
          {
            bbox: { x: 142, y: 51, width: 20, height: 20 },
            point: { x: 152, y: 61 },
            state_changed: false,
            id_score: 0.98,
            state_score: 0.01,
          },
        ],
      });
    });

    const { agent: orderedAgent, executedCalls: orderedCalls } =
      createFakeAgent();
    await orderedAgent._replay(dragOnlyPath, { selfHealing: false });
    expect(completionOrder).toEqual(['to', 'from']);
    expect(
      orderedAgent.dump.executions[0].tasks[0].output.calls.map(
        (c: { field: string }) => c.field,
      ),
    ).toEqual(['from', 'to']);
    expect(orderedCalls).toEqual([
      { action: 'DragAndDrop', param: { from: [32, 61], to: [152, 61] } },
    ]);

    // 2. When one target misses (NOT_FOUND) and the concurrent target throws a network error,
    // propagate the network error instead of entering self-healing.
    let errIdx = 0;
    rs.stubGlobal('fetch', async () => {
      errIdx += 1;
      if (errIdx === 1) {
        return echoChatCompletionResponse({
          status: 'NOT_FOUND',
          point: null,
          bbox: null,
          matches: [],
        });
      }
      throw new Error('echo upstream offline');
    });
    const { agent: errAgent, executedCalls: errCalls } = createFakeAgent();
    await expect(errAgent._replay(dragOnlyPath)).rejects.toThrow(
      'echo upstream offline',
    );
    expect(standardPlan).not.toHaveBeenCalled();
    expect(errCalls).toHaveLength(0);
    expect(
      errAgent.dump.executions[0].tasks[0].output.calls.map(
        (c: { field: string }) => c.field,
      ),
    ).toEqual(['from']);

    // 3. When one target matches and the second misses, self-healing numbers both historical targets without leaking coordinates.
    let partialIdx = 0;
    rs.stubGlobal('fetch', async () => {
      partialIdx += 1;
      if (partialIdx === 1) {
        return echoChatCompletionResponse({
          status: 'MATCH',
          point: { x: 32, y: 61 },
          bbox: { x: 22, y: 51, width: 20, height: 20 },
          matches: [
            {
              bbox: { x: 22, y: 51, width: 20, height: 20 },
              point: { x: 32, y: 61 },
              state_changed: false,
              id_score: 0.98,
              state_score: 0.01,
            },
          ],
        });
      }
      return echoChatCompletionResponse({
        status: 'NOT_FOUND',
        point: null,
        bbox: null,
        matches: [],
      });
    });
    rs.mocked(standardPlan).mockResolvedValueOnce({
      actions: [{ type: 'Sleep', param: { timeMs: 1 }, thought: 'Heal drag' }],
      shouldContinuePlanning: false,
      log: 'Healed drag',
    });
    const { agent: partialAgent } = createFakeAgent();
    await partialAgent._replay(dragOnlyPath);
    const dragHandoffPrompt = rs.mocked(standardPlan).mock.calls[0][0].text;
    expect(dragHandoffPrompt).toContain(
      'Numbered boxes mark historical target controls and are not part of the UI. 1: from (滑块起点); 2: to (icon).',
    );
    expect(dragHandoffPrompt).not.toMatch(/30,60|150,60/);
  });

  it('handles unsupported actions, planner recovery failures, matched-step limit exhaustion, and non-finite selfHealingLimit values', async () => {
    const { root, replayFilePath, baseEcho } = await writeReplayBookFixture();

    // 1. Rejects non-integer / non-finite selfHealingLimit before creating any execution.
    for (const invalidLimit of [
      -1,
      0.5,
      Number.POSITIVE_INFINITY,
      Number.NaN,
    ]) {
      const { agent } = createFakeAgent();
      await expect(
        agent._replay(replayFilePath, { selfHealingLimit: invalidLimit }),
      ).rejects.toThrow('selfHealingLimit must be a non-negative integer');
      expect(agent.dump.executions).toHaveLength(0);
    }

    // 2. Unsupported device action hands off with UNSUPPORTED_ACTION and unannotated reference frame,
    // and propagates error when planner itself fails to recover.
    const unsupportedPath = path.join(root, 'unsupported.replay.yaml');
    await writeFile(
      unsupportedPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Unsupported',
        instruction: '执行移动端专属手势',
        steps: [
          {
            action: 'AndroidBackButton',
            frames: {
              before: './frames/frame-01.png',
              after: './frames/frame-02.png',
            },
          },
        ],
      }),
      'utf8',
    );
    rs.mocked(standardPlan).mockRejectedValueOnce(
      new Error('planner service unavailable'),
    );
    const { agent: failHealAgent } = createFakeAgent();
    await expect(failHealAgent._replay(unsupportedPath)).rejects.toThrow(
      'planner service unavailable',
    );
    const unsupportedTasks = failHealAgent.dump.executions[0].tasks;
    expect(unsupportedTasks[0].output).toMatchObject({
      miss: 'UNSUPPORTED_ACTION',
      calls: [],
    });
    expect(deriveTaskStatus(unsupportedTasks[0])).toBe('failed');
    expect(deriveTaskStatus(unsupportedTasks[1])).toBe('failed');
    // Unannotated original frame is passed when there are no locator targets.
    expect(unsupportedTasks[1]?.param?.handoffContext?.images?.[0]?.url).toBe(
      pngDataUrl200x160,
    );

    // 3. Keeps a matched Step successful and appends an Error task when an interrupted action hits selfHealingLimit: 0.
    rs.stubGlobal('fetch', async () =>
      echoChatCompletionResponse({
        status: 'MATCH',
        point: { x: 80, y: 40 },
        bbox: { x: 30, y: 28, width: 120, height: 24 },
        matches: [
          {
            bbox: { x: 30, y: 28, width: 120, height: 24 },
            point: { x: 80, y: 40 },
            state_changed: false,
            id_score: 0.99,
            state_score: 0.01,
          },
        ],
      }),
    );
    const singleTapPath = path.join(root, 'limit-tap.replay.yaml');
    await writeFile(
      singleTapPath,
      yaml.dump({
        schemaVersion: 1,
        title: 'Limit tap',
        instruction: '点击协议',
        steps: [
          {
            action: 'Tap',
            param: { locate: [48, 110] },
            frames: {
              before: './frames/frame-02.png',
              after: './frames/frame-03.png',
            },
          },
        ],
        echo: {
          './frames/frame-02.png': baseEcho['./frames/frame-02.png'],
        },
      }),
      'utf8',
    );
    const { agent: limitAgent } = createFakeAgent(
      {},
      {
        onTap: async () => {
          throw new Error('interrupted tap');
        },
      },
    );
    await expect(
      limitAgent._replay(singleTapPath, { selfHealingLimit: 0 }),
    ).rejects.toThrow(
      'Replay self-healing limit reached (0/0). Step 1 requires another self-healing (ACTION_FAILED).',
    );
    const limitTasks = limitAgent.dump.executions[0].tasks;
    expect(limitTasks.map((t) => [t.subType, t.status])).toEqual([
      ['Step', 'finished'],
      ['Tap', 'failed'],
      ['Error', 'failed'],
    ]);
    expect(limitTasks[0].hitBy?.from).toBe('Replay');
  });
});
