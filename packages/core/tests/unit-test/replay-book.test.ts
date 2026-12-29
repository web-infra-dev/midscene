import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Agent } from '@/agent';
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
import {
  loadReplayBook,
  parseEchoSidecarYaml,
  parseReplayBookYaml,
  toEchoPointKey,
} from '@/replay-book';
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
  omitSidecarForShot2?: boolean;
}

async function writeReplayBookFixture(options: FixtureOptions = {}) {
  const root = await createTempDir();
  const shotsDir = path.join(root, 'screenshots');
  await mkdir(shotsDir, { recursive: true });

  await writeFile(path.join(shotsDir, 'shot-01.png'), pngBuffer200x160);
  await writeFile(path.join(shotsDir, 'shot-02.png'), pngBuffer200x160);
  await writeFile(path.join(shotsDir, 'shot-03.png'), pngBuffer200x160);

  await writeFile(
    path.join(shotsDir, 'shot-01.echo.yaml'),
    yaml.dump({
      schemaVersion: 1,
      points: {
        '80,40': {
          query: {
            bbox: { x: 30, y: 28, width: 120, height: 24 },
            control_type: 'input',
          },
        },
      },
    }),
    'utf8',
  );

  if (!options.omitSidecarForShot2) {
    await writeFile(
      path.join(shotsDir, 'shot-02.echo.yaml'),
      yaml.dump({
        schemaVersion: 1,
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
      }),
      'utf8',
    );
  }

  const steps: Record<string, unknown>[] = [
    {
      action: 'Input',
      desc: 'human-only note',
      param: {
        locate: [80, 40],
        value: '13800138000',
      },
      before: './screenshots/shot-01.png',
      after: './screenshots/shot-02.png',
    },
    {
      action: 'Tap',
      param: {
        locate: [48, 110],
      },
      before: './screenshots/shot-02.png',
      after: './screenshots/shot-03.png',
    },
  ];

  if (options.includeDragStep) {
    steps.push({
      action: 'DragAndDrop',
      param: {
        from: [30, 60],
        to: [150, 60],
      },
      before: './screenshots/shot-02.png',
      after: './screenshots/shot-03.png',
    });
  }

  if (options.includeSleepStep) {
    steps.push({
      action: 'Sleep',
      param: {
        timeMs: 5,
      },
      before: './screenshots/shot-03.png',
      after: './screenshots/shot-03.png',
    });
  }

  const replayFilePath = path.join(root, 'registration.replay.yaml');
  await writeFile(
    replayFilePath,
    yaml.dump({
      schemaVersion: 1,
      meta: {
        title: '拾光账号注册',
        createdAt: '2026-12-29T14:00:00+08:00',
        updatedAt: '2026-12-29T14:00:00+08:00',
        platform: 'web',
      },
      task: {
        prompt: '注册一个测试账号并提交表单',
      },
      steps,
    }),
    'utf8',
  );

  return { root, replayFilePath };
}

function createFakeAgent(modelOverrides: Record<string, string | number> = {}) {
  const executedCalls: Array<{ action: string; param: unknown }> = [];

  const tapAction = defineAction({
    name: 'Tap',
    description: 'Tap element',
    paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
    call: async (param) => {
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
  it('parses .replay.yaml and rejects invalid timestamps or path traversal', async () => {
    expect(() =>
      parseReplayBookYaml(`
schemaVersion: 1
meta:
  title: Test
  createdAt: "2026-12-29T14:00:00Z"
  updatedAt: "2026-12-28T14:00:00Z"
task:
  prompt: Do something
steps:
  - action: Sleep
    before: ./a.png
    after: ./a.png
`),
    ).toThrow('updatedAt');

    const { root, replayFilePath } = await writeReplayBookFixture();
    const { book } = await loadReplayBook(replayFilePath);
    expect(book.steps[0].desc).toBe('human-only note');
    expect(book.steps[1].desc).toBeUndefined();

    const traversalFile = path.join(root, 'bad.replay.yaml');
    await writeFile(
      traversalFile,
      yaml.dump({
        schemaVersion: 1,
        meta: { title: 'Bad', createdAt: '2026-12-29T14:00:00Z' },
        task: { prompt: 'Escape' },
        steps: [
          {
            action: 'Sleep',
            before: '../outside.png',
            after: './screenshots/shot-01.png',
          },
        ],
      }),
      'utf8',
    );
    await expect(loadReplayBook(traversalFile)).rejects.toThrow(
      'must stay within',
    );
  });

  it('uses exact coordinate keys even for overlapping boxes and fractional points', () => {
    const sidecar = parseEchoSidecarYaml(`
schemaVersion: 1
points:
  "0,0":
    query: { bbox: { x: 0, y: 0, width: 20, height: 20 }, control_type: icon }
  "1.5,2":
    query: { bbox: { x: 0, y: 0, width: 30, height: 30 }, control_type: button }
`);
    expect(sidecar.points[toEchoPointKey([1.5, 2])].query.control_type).toBe(
      'button',
    );
    expect(sidecar.points[toEchoPointKey([0, 0])].query.control_type).toBe(
      'icon',
    );
    expect(sidecar.points[toEchoPointKey([1, 2])]).toBeUndefined();
  });

  it('rejects duplicate and noncanonical keys and legacy metadata', () => {
    const entry =
      'query: { bbox: { x: 0, y: 0, width: 1, height: 1 }, control_type: icon }';
    const header = 'schemaVersion: 1\npoints:\n';
    const line = `  "0,0": { ${entry} }\n`;
    expect(() => parseEchoSidecarYaml(header + line + line)).toThrow(
      /duplicated mapping key/,
    );
    for (const key of ['01,2', '1, 2', '-1,2', '1,2,3', 'NaN,0']) {
      expect(() =>
        parseEchoSidecarYaml(header + line.replace('0,0', key)),
      ).toThrow(/coordinate key/);
    }
    expect(() =>
      parseEchoSidecarYaml(`${header}${line}image: {}\ntargets: []`),
    ).toThrow(/Invalid Echo sidecar/);
  });

  it('checks points and boxes against the actual screenshot dimensions', async () => {
    const { root, replayFilePath } = await writeReplayBookFixture();
    for (const [key, x] of [
      ['200,0', 0],
      ['0,0', 200],
    ] as const) {
      await writeFile(
        path.join(root, 'screenshots/shot-01.echo.yaml'),
        yaml.dump({
          schemaVersion: 1,
          points: {
            [key]: {
              query: {
                bbox: { x, y: 0, width: 1, height: 1 },
                control_type: 'icon',
              },
            },
          },
        }),
      );
      await expect(loadReplayBook(replayFilePath)).rejects.toThrow(
        'outside image bounds',
      );
    }
  });
});

describe('Agent.replay execution with @midscene/echo', () => {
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

    await agent.replay(replayFilePath, { maxFallbacks: 0 });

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

    // 4 Echo calls * 15 tokens each = 60 tokens recorded in Agent metrics.
    expect(agent.metrics.totalTokens).toBe(60);
    expect(agent.metrics.byIntent['replay-locate']?.calls).toBe(4);
  });

  it('treats multiple Echo matches (matches.length > 1) as AMBIGUOUS_MATCH and recovers current step in path-first mode', async () => {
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
      log: 'Completed step 2 via AI fallback',
    });

    await agent.replay(replayFilePath, {
      fallbackStrategy: 'path-first',
      maxFallbacks: 1,
    });

    expect(standardPlan).toHaveBeenCalledOnce();
    const planCallArg = rs.mocked(standardPlan).mock.calls[0][0];
    expect(planCallArg.text).toContain('<handoff_context>');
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

  it('hands off the entire remaining goal in goal-first mode when NOT_FOUND occurs', async () => {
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

    await agent.replay(replayFilePath, {
      fallbackStrategy: 'goal-first',
    });

    // Step 1 missed and goal-first took over, so Step 2 never called Echo.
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

  it('fails immediately without invoking planner when maxFallbacks is exceeded', async () => {
    const { replayFilePath } = await writeReplayBookFixture();
    const { agent } = createFakeAgent();

    rs.stubGlobal('fetch', async () =>
      echoChatCompletionResponse({
        status: 'NOT_FOUND',
        point: null,
        bbox: null,
        matches: [],
      }),
    );

    await expect(
      agent.replay(replayFilePath, { maxFallbacks: 0 }),
    ).rejects.toThrow('Replay fallback limit reached (0/0)');
    expect(standardPlan).not.toHaveBeenCalled();
  });

  it('fails fast before hitting Echo when .echo.yaml is missing, point is absent despite falling inside a BBox, or modelFamily is wrong', async () => {
    const { root, replayFilePath } = await writeReplayBookFixture({
      omitSidecarForShot2: true,
    });
    const { agent } = createFakeAgent();
    const fetchMock = rs.fn();
    rs.stubGlobal('fetch', fetchMock);

    await expect(agent.replay(replayFilePath)).rejects.toThrow(
      'requires precompiled Echo sidecar',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const missReplayPath = path.join(root, 'miss-point.replay.yaml');
    await writeFile(
      missReplayPath,
      yaml.dump({
        schemaVersion: 1,
        meta: { title: 'Miss', createdAt: '2026-12-29T14:00:00+08:00' },
        task: { prompt: 'Click uncompiled point' },
        steps: [
          {
            action: 'Tap',
            param: { locate: [81, 40] },
            before: './screenshots/shot-01.png',
            after: './screenshots/shot-02.png',
          },
        ],
      }),
      'utf8',
    );
    await expect(agent.replay(missReplayPath)).rejects.toThrow(
      'missing precompiled point "81,40"',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    const { agent: wrongFamilyAgent } = createFakeAgent({
      MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY: 'qwen3-vl',
    });
    await expect(wrongFamilyAgent.replay(replayFilePath)).rejects.toThrow(
      'MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY=midscene-echo',
    );
  });
});
