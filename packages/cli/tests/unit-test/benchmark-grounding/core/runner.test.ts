import { lstat, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { runBenchmark, runTestcase } from '@/benchmark-grounding/core/runner';
import type { ModelCallConfig } from '@/benchmark-grounding/core/schemas';
import { loadTestcases } from '@/benchmark-grounding/core/testcase';
import type { AiActOptions, DeviceAction } from '@midscene/core';
import type { ActionTapParam } from '@midscene/core/device';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import { version } from '../../../../package.json';
import { fixture } from '../fixture';

const mocks = rs.hoisted(() => ({
  locate: rs.fn(),
  destroy: rs.fn(),
  instances: [] as {
    device: {
      screenshotBase64: () => Promise<string>;
      size: () => Promise<{ width: number; height: number }>;
      actionSpace: () => DeviceAction[];
      beforeInvokeAction?: (
        name: string,
        param: ActionTapParam,
      ) => Promise<void>;
    };
    dump: { executions: { tasks: unknown[] }[] };
    options: {
      modelConfig: Record<string, string>;
      screenshotShrinkFactor: number;
      replanningCycleLimit?: number;
      onLLMUsage: (usage: Record<string, unknown>) => void;
      createOpenAIClient: (
        client: {
          withOptions: (options: {
            fetch: typeof fetch;
            maxRetries: number;
          }) => unknown;
        },
        options: Record<string, unknown>,
      ) => Promise<unknown>;
    };
  }[],
}));
rs.mock('@midscene/core', () => ({
  Agent: class {
    dump: (typeof mocks.instances)[number]['dump'] = { executions: [] };

    constructor(
      public device: (typeof mocks.instances)[number]['device'],
      public options: (typeof mocks.instances)[number]['options'],
    ) {
      mocks.instances.push(this);
    }
    async aiLocate(prompt: string, options?: { abortSignal?: AbortSignal }) {
      return mocks.locate(prompt, this, options?.abortSignal);
    }
    async aiAct(prompt: string, options?: AiActOptions) {
      const locate = await mocks.locate(
        prompt,
        this,
        options?.abortSignal,
        options?.cacheable,
        options?.context,
      );
      if (locate) {
        await this.device.beforeInvokeAction?.('Tap', { locate });
      }
    }
    destroy() {
      return mocks.destroy(this);
    }
  },
}));

const model: ModelCallConfig = {
  name: 'test-api-model',
  family: 'qwen3',
  displayName: 'Test model',
  baseUrl: 'https://private.example.com/v1',
  apiKey: 'secret-key-for-testing',
};
const directories: string[] = [];
async function outputRoot() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'benchmark-grounding-run-'),
  );
  directories.push(directory);
  return directory;
}
async function readResult(
  directory: string,
  name = 'case-a',
  modelDirectory = 'Test_model',
) {
  return JSON.parse(
    await readFile(
      path.join(directory, 'results', modelDirectory, `${name}.json`),
      'utf8',
    ),
  );
}
async function observeRequest(
  agent: (typeof mocks.instances)[number],
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const transport = rs.fn(async () => response);
  const wrapped = (await agent.options.createOpenAIClient(
    { withOptions: (options) => options },
    { fetch: transport },
  )) as { fetch: typeof fetch; maxRetries: number };
  expect(wrapped.maxRetries).toBe(0);
  const received = await wrapped.fetch('https://example.com/mock-request');
  expect(transport).toHaveBeenCalledTimes(1);
  expect(received).toBe(response);
  expect(await received.json()).toEqual(body);
}
beforeEach(() => {
  rs.clearAllMocks();
  mocks.instances.length = 0;
  mocks.locate.mockResolvedValue({ center: [0.5, 0.5] });
  mocks.destroy.mockResolvedValue(undefined);
});
afterEach(async () => {
  rs.restoreAllMocks();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('runTestcase', () => {
  it('uses the selected instruction and captured image through an isolated model config', async () => {
    const testcase = fixture('case-a', { instructionLanguage: 'zh' });
    const expectedImage = Buffer.from(testcase.files['image.png']);
    const extraBody = { reasoning: { enabled: false } };
    const pending = runTestcase({
      testcase,
      locateMode: 'aiAct',
      model: {
        ...model,
        reasoningEnabled: 'default',
        extraBody,
      },
    });
    testcase.testcase.instruction.zh = 'caller mutation';
    testcase.files['image.png'].fill(0);
    extraBody.reasoning.enabled = true;
    const result = await pending;
    expect(result.output).toMatchObject({
      type: 'POINT',
      correct: true,
      center: [0.5, 0.5],
    });
    expect(mocks.locate.mock.calls[0][0]).toBe(
      '点击以下指令指向的元素，只点击一次：\n定位目标',
    );
    expect(mocks.locate.mock.calls[0][2]?.aborted).toBe(false);
    expect(mocks.locate.mock.calls[0][3]).toBe(false);
    expect(mocks.locate.mock.calls[0][4]).toBe(
      '如果当前截图中没有符合指令描述的元素，不要猜测点击位置，也不要用相似元素代替。将任务标记为未成功并结束；结束原因只填 target_absent，不附加解释。',
    );
    expect(mocks.instances[0].options.replanningCycleLimit).toBe(0);
    expect(mocks.instances[0].device.actionSpace()).toMatchObject([
      { name: 'Tap', delayBeforeRunner: 0, delayAfterRunner: 0 },
    ]);
    expect(await mocks.instances[0].device.screenshotBase64()).toBe(
      `data:image/png;base64,${expectedImage.toString('base64')}`,
    );
    expect(mocks.instances[0].options.modelConfig).toMatchObject({
      MIDSCENE_MODEL_NAME: model.name,
      MIDSCENE_MODEL_API_KEY: model.apiKey,
      MIDSCENE_MODEL_RETRY_COUNT: '0',
      MIDSCENE_MODEL_REASONING_ENABLED: 'default',
      MIDSCENE_MODEL_EXTRA_BODY_JSON: '{"reasoning":{"enabled":false}}',
    });
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(result.profiling.usageStatus).toBe('missing');
    expect(result.profiling.calls).toBeUndefined();
  });

  it('counts GT edges as correct and rejects valid wrong points without execution errors', async () => {
    mocks.locate
      .mockResolvedValueOnce({ center: [1, 0] })
      .mockResolvedValueOnce({ center: [2, 0] });
    expect(
      (await runTestcase({ testcase: fixture(), model })).output.correct,
    ).toBe(true);
    expect(
      (await runTestcase({ testcase: fixture(), model })).output,
    ).toMatchObject({ type: 'POINT', correct: false });
  });

  it('owns its returned coordinates independently of the SDK response', async () => {
    const located = {
      center: [0.5, 0.5],
      rect: { left: 0, top: 0, width: 1, height: 1 },
    };
    mocks.locate.mockResolvedValue(located);
    const result = await runTestcase({ testcase: fixture(), model });
    located.center[0] = 10;
    located.rect.left = 10;
    expect(result.output.center).toEqual([0.5, 0.5]);
    expect(result.output.rect?.left).toBe(0);
  });

  it('does not treat a locate error or an exception mentioning target_absent as a planner refusal', async () => {
    mocks.locate
      .mockRejectedValueOnce(
        Object.assign(new Error('Target absent'), {
          locateOutcome: 'not-found',
        }),
      )
      .mockRejectedValueOnce(new Error('target_absent'));
    const testcase = fixture('refusal', { groundTruth: 'REFUSAL' });
    const options = { testcase, model, locateMode: 'aiAct' as const };
    expect((await runTestcase(options)).output.type).toBe('ERROR');
    expect((await runTestcase(options)).output.type).toBe('ERROR');
  });

  it('accepts the first resolved Tap when a static screenshot hits the replanning limit', async () => {
    mocks.locate.mockImplementation(async (prompt, agent) => {
      expect(prompt).toBe(
        'Tap the element described by the following instruction once:\nLocate the target',
      );
      await agent.device.beforeInvokeAction?.('Tap', {
        locate: { description: 'target', center: [0.5, 0.5] },
      });
      await agent.device.beforeInvokeAction?.('Tap', {
        locate: { description: 'another target', center: [2, 2] },
      });
      throw new Error(
        'Task stopped: the planning cycle limit (0) has been reached.',
      );
    });
    const result = await runTestcase({
      testcase: fixture(),
      model,
      locateMode: 'aiAct',
    });
    expect(result.output).toEqual({
      type: 'POINT',
      center: [0.5, 0.5],
      correct: true,
    });
  });

  it('does not suppress other execution errors after a resolved Tap', async () => {
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      await agent.device.beforeInvokeAction?.('Tap', {
        locate: { description: 'target', center: [0.5, 0.5] },
      });
      throw new Error('Unrelated execution failure');
    });
    expect(
      (await runTestcase({ testcase: fixture(), model, locateMode: 'aiAct' }))
        .output,
    ).toMatchObject({
      type: 'ERROR',
      error: { message: 'Unrelated execution failure' },
    });
  });

  it('does not score a missing Tap as a refusal', async () => {
    mocks.locate.mockResolvedValueOnce(undefined);
    const testcase = fixture('refusal', { groundTruth: 'REFUSAL' });
    const result = await runTestcase({ testcase, model, locateMode: 'aiAct' });
    expect(result.output.type).toBe('ERROR');
  });

  it('restores Jev horizontal and vertical coordinates using their actual rounded sizes', async () => {
    const [record] = await loadTestcases({
      directory: fileURLToPath(
        new URL('../../../benchmark-grounding/testcases/', import.meta.url),
      ),
      names: ['WEB-v1-016'],
    });
    mocks.locate.mockResolvedValue({
      center: [100, 100],
      rect: { left: 10, top: 20, width: 30, height: 40 },
    });
    const result = await runTestcase({
      testcase: record,
      model: { ...model, family: 'jev' },
    });
    const instance = mocks.instances[0];
    const { width, height } = await instance.device.size();
    const shrink = Math.max(1, width / 1568, height / 1568);
    const scaleX = width / Math.round(width / shrink);
    const scaleY = height / Math.round(height / shrink);
    expect(shrink).toBeGreaterThan(1);
    expect(scaleX).not.toBe(scaleY);
    expect(instance.options.screenshotShrinkFactor).toBe(shrink);
    expect(result.output.center).toEqual([100 * scaleX, 100 * scaleY]);
    expect(result.output.rect).toEqual({
      left: 10 * scaleX,
      top: 20 * scaleY,
      width: 30 * scaleX,
      height: 40 * scaleY,
    });
  });

  it('returns at timeout while cleanup is pending and freezes late usage and outcomes', async () => {
    const timeoutMs = 20;
    const clock = rs.spyOn(performance, 'now').mockReturnValue(0);
    let finishCleanup: (() => void) | undefined;
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      agent.options.onLLMUsage({
        prompt_tokens: 2,
        completion_tokens: 3,
        total_tokens: 5,
      });
      return { center: [0.5, 0.5] };
    });
    mocks.destroy.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve;
          clock.mockReturnValue(timeoutMs);
        }),
    );
    const result = await runTestcase({
      testcase: fixture(),
      model,
      timeoutMs,
    });
    expect(result.output).toMatchObject({
      type: 'ERROR',
      error: { code: 'TIMEOUT' },
    });
    expect(result.profiling.durationMs).toBeGreaterThanOrEqual(20);
    expect(result.profiling).toMatchObject({
      usageStatus: 'partial',
      calls: 1,
      totalTokens: 5,
    });
    const frozen = JSON.stringify(result);
    mocks.instances[0].options.onLLMUsage({ total_tokens: 9999 });
    finishCleanup?.();
    await Promise.resolve();
    expect(JSON.stringify(result)).toBe(frozen);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.output)).toBe(true);
  });

  it('treats exactly timeoutMs as timeout even before the timer callback runs', async () => {
    let now = 0;
    rs.spyOn(performance, 'now').mockImplementation(() => now);
    mocks.locate.mockImplementation(async () => {
      now = 10;
      return { center: [0.5, 0.5] };
    });
    const result = await runTestcase({
      testcase: fixture(),
      model,
      timeoutMs: 10,
    });
    expect(result.profiling.durationMs).toBe(10);
    expect(mocks.locate.mock.calls[0][2]?.aborted).toBe(true);
    expect(result.output).toMatchObject({
      type: 'ERROR',
      error: { code: 'TIMEOUT' },
    });
  });

  it('handles late rejected model requests without overwriting timeout', async () => {
    const timeoutMs = 10;
    const clock = rs.spyOn(performance, 'now').mockReturnValue(0);
    let rejectRequest: ((reason: Error) => void) | undefined;
    mocks.locate.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRequest = reject;
          clock.mockReturnValue(timeoutMs);
        }),
    );
    const result = await runTestcase({
      testcase: fixture(),
      model,
      timeoutMs,
    });
    expect(result.output.error?.code).toBe('TIMEOUT');
    const frozen = JSON.stringify(result);
    rejectRequest?.(new Error('late provider failure'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(JSON.stringify(result)).toBe(frozen);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it('records partial SDK usage honestly when a request fails', async () => {
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      agent.options.onLLMUsage({
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      });
      throw Object.assign(new Error('401 Unauthorized'), {
        status: 401,
      });
    });
    const result = await runTestcase({ testcase: fixture(), model });
    expect(result.profiling.usageStatus).toBe('partial');
    expect(result.profiling.usageNote).toContain(
      'completeness cannot be verified',
    );
    expect(result.output.error?.retryable).toBe(false);
  });

  it.each([
    [
      { usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
      0,
      0,
      0,
    ],
    [
      {
        usage: {
          input_tokens: 10,
          output_tokens: 20,
          total_tokens: 30,
          input_tokens_details: { cached_tokens: 2 },
        },
      },
      10,
      20,
      30,
    ],
  ])(
    'observes raw Chat/Responses usage including true zero without consuming SDK responses',
    async (body, input, output, total) => {
      mocks.locate.mockImplementation(async (_prompt, agent) => {
        await observeRequest(agent, body);
        return { center: [0.5, 0.5] };
      });
      const result = await runTestcase({ testcase: fixture(), model });
      expect(result.profiling).toMatchObject({
        usageStatus: 'complete',
        calls: 1,
        totalPromptTokens: input,
        totalCompletionTokens: output,
        totalTokens: total,
      });
      expect(
        mocks.instances[0].options.modelConfig.MIDSCENE_MODEL_STREAM_MODE,
      ).toBe('non-stream');
    },
  );

  it('collects provider revisions independently of usage and ignores aliases, request echoes and errors', async () => {
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      await observeRequest(agent, {
        model: model.name,
        modelVersion: 'release-alder',
      });
      await observeRequest(agent, { model: 'provider/model-001' });
      await observeRequest(agent, { model: 'provider/model-001' });
      await observeRequest(agent, {
        model: 'provider/model-002',
        meta: { snapshot_id: 'cedar' },
      });
      await observeRequest(agent, { model: 'provider/model-003' }, 200, {
        'x-model-version': 'birch',
      });
      await observeRequest(agent, {
        model: 'test-api-model',
        metadata: { modelVersion: 'caller-supplied' },
      });
      await observeRequest(agent, {
        metadata: { modelVersion: 'provider-overrode' },
      });
      await observeRequest(agent, { modelVersion: model.name });
      await observeRequest(agent, { model: 'provider/seed-latest-version' });
      await observeRequest(agent, { model: 'ptu_region-2026-11-17' });
      await observeRequest(agent, { model: 'provider/model-004' }, 403);
      return { center: [0.5, 0.5] };
    });
    const result = await runTestcase({
      testcase: fixture(),
      model: {
        ...model,
        extraBody: { metadata: { modelVersion: 'caller-supplied' } },
      },
    });
    expect(result.profiling.usageStatus).toBe('missing');
    expect(result.profiling.snapshotIds).toEqual([
      'release-alder',
      'provider/model-001',
      'cedar',
      'birch',
      'provider-overrode',
      model.name,
    ]);
  });

  it('distinguishes incomplete raw usage from missing usage and counts every actual request', async () => {
    mocks.locate
      .mockImplementationOnce(async (_prompt, agent) => {
        await observeRequest(agent, { usage: { prompt_tokens: 4 } });
        await observeRequest(agent, {});
        return { center: [0.5, 0.5] };
      })
      .mockImplementationOnce(async (_prompt, agent) => {
        await observeRequest(agent, {});
        agent.options.onLLMUsage({
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
        });
        return { center: [0.5, 0.5] };
      });
    const partial = await runTestcase({ testcase: fixture(), model });
    expect(partial.profiling).toMatchObject({
      usageStatus: 'partial',
      calls: 2,
      totalPromptTokens: 4,
    });
    expect(partial.profiling.totalCompletionTokens).toBeUndefined();
    const missing = await runTestcase({ testcase: fixture(), model });
    expect(missing.profiling).toMatchObject({
      usageStatus: 'missing',
      calls: 1,
    });
    expect(missing.profiling.totalTokens).toBeUndefined();
  });

  it('uses observed HTTP auth status when SDK wrapping drops it', async () => {
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      await observeRequest(agent, { error: 'invalid key' }, 401);
      throw new Error('SDK wrapped request failed');
    });
    const result = await runTestcase({ testcase: fixture(), model });
    expect(result.output.error?.retryable).toBe(false);
    expect(result.profiling).toMatchObject({
      calls: 1,
      usageStatus: 'missing',
    });
  });

  it('does not add raw response usage arriving after timeout', async () => {
    const timeoutMs = 15;
    const clock = rs.spyOn(performance, 'now').mockReturnValue(0);
    let finish: ((response: Response) => void) | undefined;
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      const wrapped = (await agent.options.createOpenAIClient(
        { withOptions: (options: unknown) => options },
        {
          fetch: () =>
            new Promise<Response>((resolve) => {
              finish = resolve;
              clock.mockReturnValue(timeoutMs);
            }),
        },
      )) as { fetch: typeof fetch };
      await wrapped.fetch('https://example.com/mock-request');
      return { center: [0.5, 0.5] };
    });
    const result = await runTestcase({
      testcase: fixture(),
      model,
      timeoutMs,
    });
    expect(result.profiling).toMatchObject({
      calls: 1,
      usageStatus: 'missing',
    });
    const saved = JSON.stringify(result);
    finish?.(
      new Response(
        JSON.stringify({
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(JSON.stringify(result)).toBe(saved);
  });

  it('retains verified Jev usage while missing usage and failed attempts remain unknown', async () => {
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      agent.options.onLLMUsage({
        response_model_name: 'typesafe/jev-1.16-20261216',
        prompt_tokens: 0,
        completion_tokens: 2,
        total_tokens: 2,
      });
      return { center: [0.5, 0.5] };
    });
    const result = await runTestcase({
      testcase: fixture(),
      model: { ...model, family: 'jev' },
    });
    expect(result.profiling).toMatchObject({
      usageStatus: 'complete',
      calls: 1,
      totalPromptTokens: 0,
      totalCompletionTokens: 2,
      snapshotIds: ['typesafe/jev-1.16-20261216'],
    });
  });
});

describe('runBenchmark', () => {
  it('captures inputs before awaiting and writes only independent snapshots and results', async () => {
    const outputDirectory = await outputRoot();
    const record = fixture();
    const originalJson = Buffer.from(record.files['index.json']);
    const originalImage = Buffer.from(record.files['image.png']);
    const datasetLicense =
      'Copyright © Test Author\r\n\r\nComplete license.\r\n';
    const sha = record.testcaseSha256;
    const progress = rs.fn();
    const pending = runBenchmark({
      testcases: [record],
      models: [model],
      datasetLicense,
      outputDirectory,
      onProgress: progress,
    });
    record.testcase.instruction.en = 'mutated after entry';
    record.testcase.groundTruth = 'REFUSAL';
    record.files['index.json'].fill(0);
    record.files['image.png'].fill(0);
    record.testcaseSha256 = '0'.repeat(64);
    const { directory } = await pending;
    expect(
      JSON.parse(await readFile(path.join(directory, 'meta.json'), 'utf8')),
    ).toMatchObject({
      evaluationId: path.basename(directory),
      locateMode: 'aiLocate',
    });
    expect(
      await readFile(path.join(directory, 'testcases/case-a/index.json')),
    ).toEqual(originalJson);
    expect(
      await readFile(path.join(directory, 'testcases/case-a/image.png')),
    ).toEqual(originalImage);
    const result = await readResult(directory);
    expect(result.output).toMatchObject({ type: 'POINT', correct: true });
    expect(result.consistency.testcaseSha256).toBe(sha);
    expect(result.input).toMatchObject({
      instruction: 'Locate the target',
      groundTruth: [0, 1, 1, 0],
      displayName: 'Test model',
    });
    expect((await readdir(directory)).sort()).toEqual([
      'LICENSE',
      'meta.json',
      'results',
      'testcases',
    ]);
    expect(await readFile(path.join(directory, 'LICENSE'))).toEqual(
      Buffer.from(datasetLicense),
    );
    for (const file of ['meta.json', 'results/Test_model/case-a.json']) {
      const contents = await readFile(path.join(directory, file), 'utf8');
      expect(contents).not.toContain(model.apiKey);
      expect(contents).not.toContain(model.baseUrl);
    }
    expect(progress).toHaveBeenCalledWith({
      completed: 1,
      total: 1,
      model: 'Test model',
      testcase: 'case-a',
      status: 'POINT',
      correct: true,
      profiling: result.profiling,
      attemptCount: 1,
    });
  });

  it('uses and records aiAct when selected for a run', async () => {
    const { directory } = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory: await outputRoot(),
      locateMode: 'aiAct',
    });
    expect(
      JSON.parse(await readFile(path.join(directory, 'meta.json'), 'utf8')),
    ).toMatchObject({ locateMode: 'aiAct' });
    expect((await readResult(directory)).output).toMatchObject({
      type: 'POINT',
      correct: true,
    });
    expect(mocks.instances[0].device.actionSpace()).toMatchObject([
      { name: 'Tap' },
    ]);
  });

  it('rejects parsed prompt, GT or SHA mismatches before any model call', async () => {
    for (const mismatch of ['prompt', 'gt', 'sha']) {
      const record = fixture();
      if (mismatch === 'prompt') record.testcase.instruction.en = 'altered';
      if (mismatch === 'gt') record.testcase.groundTruth = 'REFUSAL';
      if (mismatch === 'sha') record.testcaseSha256 = '0'.repeat(64);
      const outputDirectory = await outputRoot();
      await expect(
        runBenchmark({ testcases: [record], models: [model], outputDirectory }),
      ).rejects.toThrow();
      expect(await readdir(outputDirectory)).toEqual([]);
    }
    expect(mocks.locate).not.toHaveBeenCalled();
  });

  it('saves independent metadata and physical testcase files before the first request', async () => {
    const outputDirectory = await outputRoot();
    const extraBody = { reasoning: { enabled: false } };
    const models: ModelCallConfig[] = [
      {
        ...model,
        name: 'test-api-model-20261113',
        protocol: 'openai-chat',
        reasoningEnabled: false,
        extraBody,
      },
      { ...model, name: 'second-api-model-20261114', displayName: 'No flags' },
    ];
    const meta = {
      models: {
        'Test model': {
          displayFamily: 'Captured family',
          name: 'wrong-version',
          family: 'wrong-family',
          displayName: 'wrong-display-name',
          protocol: 'openai-responses' as const,
          reasoningEnabled: true,
          reference: {
            source: 'Test provider',
            url: 'https://example.com/model',
            observedAt: '2026-11-25',
            performance: {
              timeToFirstTokenMs: 77,
              outputTokensPerSecond: 'INFINITY' as const,
            },
          },
        },
        'No flags': {
          name: 'wrong-version',
          family: 'wrong-family',
          displayName: 'wrong-display-name',
          protocol: 'openai-responses' as const,
          reasoningEnabled: true,
        },
        Unused: { displayFamily: 'Unused family' },
      },
    };
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      expect(agent.options.modelConfig.MIDSCENE_MODEL_EXTRA_BODY_JSON).toBe(
        agent.options.modelConfig.MIDSCENE_MODEL_NAME ===
          'test-api-model-20261113'
          ? '{"reasoning":{"enabled":false}}'
          : undefined,
      );
      const [id] = await readdir(outputDirectory);
      const directory = path.join(outputDirectory, id);
      const metadata = JSON.parse(
        await readFile(path.join(directory, 'meta.json'), 'utf8'),
      );
      expect(metadata.models).toEqual({
        'Test model': {
          displayFamily: 'Captured family',
          name: 'test-api-model-20261113',
          family: model.family,
          displayName: 'Test model',
          protocol: 'openai-chat',
          reasoningEnabled: false,
          reference: {
            source: 'Test provider',
            url: 'https://example.com/model',
            observedAt: '2026-11-25',
            performance: {
              timeToFirstTokenMs: 77,
              outputTokensPerSecond: 'INFINITY',
            },
          },
        },
        'No flags': {
          name: 'second-api-model-20261114',
          family: model.family,
          displayName: 'No flags',
        },
      });
      expect(JSON.stringify(metadata)).not.toContain(model.apiKey);
      expect(JSON.stringify(metadata)).not.toContain(model.baseUrl);
      for (const filename of ['index.json', 'index.sha256', 'image.png']) {
        const stat = await lstat(
          path.join(directory, 'testcases/case-a', filename),
        );
        expect(stat.isSymbolicLink()).toBe(false);
        expect(stat.nlink).toBe(1);
      }
      return { center: [0.5, 0.5] };
    });
    const pending = runBenchmark({
      testcases: [fixture()],
      models,
      meta,
      outputDirectory,
    });
    meta.models['Test model'].displayFamily = 'Later mutation';
    models[0].name = 'Later model mutation';
    extraBody.reasoning.enabled = true;
    const { directory } = await pending;
    for (const name of ['Test_model', 'No_flags'])
      expect(
        (await readResult(directory, 'case-a', name)).output,
      ).toMatchObject({
        type: 'POINT',
        correct: true,
      });
  });

  it('refuses to overwrite an existing run directory', async () => {
    const outputDirectory = await outputRoot();
    rs.spyOn(Date, 'now').mockReturnValue(12345);
    const first = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory,
    });
    await expect(
      runBenchmark({
        testcases: [fixture()],
        models: [model],
        outputDirectory,
      }),
    ).rejects.toThrow();
    expect(mocks.locate).toHaveBeenCalledTimes(1);
    expect((await readResult(first.directory)).output).toMatchObject({
      type: 'POINT',
      correct: true,
    });
  });

  it('uses only the successful attempt for the result and CLI progress', async () => {
    const progress = rs.fn();
    const before = Date.now();
    mocks.locate
      .mockImplementationOnce(async (_prompt, agent) => {
        await observeRequest(agent, {
          model: 'model-2026-11-21',
          usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
        });
        throw new Error('Model output parsing failed');
      })
      .mockImplementationOnce(async (_prompt, agent) => {
        await observeRequest(agent, {
          model: 'model-2026-11-22',
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        });
        return { center: [0.5, 0.5] };
      });
    const { directory } = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory: await outputRoot(),
      onProgress: progress,
    });
    const result = await readResult(directory);
    expect(result.attempts).toHaveLength(2);
    expect(result.midsceneVersion).toBe(version);
    expect(result.profiling).toEqual(result.attempts[1].profiling);
    expect(result.attempts[0].profiling.startTime).toBeGreaterThanOrEqual(
      before,
    );
    expect(result.attempts[1].profiling.startTime).toBeGreaterThanOrEqual(
      result.attempts[0].profiling.startTime,
    );
    expect(result.attempts[1].profiling.startTime).toBeLessThanOrEqual(
      Date.now(),
    );
    expect(result.attempts[0].profiling.snapshotIds).toEqual([
      'model-2026-11-21',
    ]);
    expect(result.output).toMatchObject({ type: 'POINT', correct: true });
    expect(result.profiling).toMatchObject({
      snapshotIds: ['model-2026-11-22'],
      usageStatus: 'complete',
      calls: 1,
      totalPromptTokens: 3,
      totalCompletionTokens: 4,
      totalTokens: 7,
    });
    expect(progress).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptCount: 2,
        profiling: result.profiling,
      }),
    );
  });

  it('preserves complete error messages in progress and saved results', async () => {
    const providerMessage = [
      `Request to ${model.baseUrl} failed with Bearer ${model.apiKey}`,
      'Provider diagnostic text.'.repeat(100),
      'End of the provider response.',
    ].join('\n');
    mocks.locate.mockImplementation(async (_prompt, agent) => {
      await observeRequest(agent, {
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      });
      throw new Error(providerMessage, {
        cause: { name: 'AuthenticationError', status: 401 },
      });
    });
    const { directory } = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory: await outputRoot(),
      onProgress: (progress) => {
        expect(progress.attemptCount).toBe(1);
        expect(progress.error?.message).toBe(providerMessage);
        progress.profiling.durationMs = 999999;
        progress.profiling.totalTokens = 999999;
        progress.profiling.usageStatus = 'missing';
        if (progress.error) {
          progress.error.message = 'caller mutation';
          progress.error.retryable = true;
        }
      },
    });
    const result = await readResult(directory);
    expect(result.output.error).toMatchObject({
      message: providerMessage,
      retryable: false,
    });
    expect(result.profiling).toMatchObject({
      usageStatus: 'complete',
      calls: 1,
      totalPromptTokens: 2,
      totalCompletionTokens: 3,
      totalTokens: 5,
    });
    expect(result.profiling.durationMs).not.toBe(999999);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0].output.error).toEqual(result.output.error);
  });

  it('retains every execution retry and its SDK usage, but never retries wrong answers or refusals', async () => {
    mocks.locate
      .mockImplementationOnce(async (_prompt, agent) => {
        agent.options.onLLMUsage({
          prompt_tokens: 1,
          completion_tokens: 2,
          total_tokens: 3,
        });
        throw new Error('output parsing failed');
      })
      .mockImplementationOnce(async (_prompt, agent) => {
        agent.options.onLLMUsage({
          prompt_tokens: 3,
          completion_tokens: 4,
          total_tokens: 7,
        });
        return { center: [2, 2] };
      })
      .mockImplementationOnce(async (_prompt, agent) => {
        throw Object.assign(new Error('Target not found'), {
          locateOutcome: 'not-found',
        });
      });
    const { directory } = await runBenchmark({
      testcases: [fixture('case-a'), fixture('case-b')],
      models: [model],
      outputDirectory: await outputRoot(),
      concurrency: 1,
    });
    const a = await readResult(directory, 'case-a');
    const b = await readResult(directory, 'case-b');
    expect(mocks.locate).toHaveBeenCalledTimes(3);
    // The retry joins the same global queue after case-b's first attempt.
    expect(a.attempts).toHaveLength(2);
    expect(b.attempts).toHaveLength(1);
    expect(a.output.type).toBe('REFUSAL');
    expect(b.output).toMatchObject({ type: 'POINT', correct: false });
    expect(a.attempts[0].profiling.totalTokens).toBe(3);
    expect(a.profiling.totalTokens).toBeUndefined();
    expect(b.profiling.totalTokens).toBe(7);
    expect(a.profiling.usageStatus).toBe('missing');
  });

  it('defaults to two retries for execution failures and skips deterministic authentication retries', async () => {
    mocks.locate.mockRejectedValue(new Error('temporary network failure'));
    const first = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory: await outputRoot(),
    });
    const failed = await readResult(first.directory);
    expect(failed.attempts).toHaveLength(3);
    expect(failed.profiling).toEqual(failed.attempts[2].profiling);
    mocks.locate.mockClear();
    mocks.locate.mockRejectedValue(
      Object.assign(new Error('unauthorized'), {
        cause: { name: 'AuthenticationError', status: 401 },
      }),
    );
    const second = await runBenchmark({
      testcases: [fixture()],
      models: [model],
      outputDirectory: await outputRoot(),
    });
    expect((await readResult(second.directory)).attempts).toHaveLength(1);
    expect(mocks.locate).toHaveBeenCalledTimes(1);
  });

  it.each([0, 3])(
    'never retries a planning cycle limit of %s even when retries are enabled',
    async (limit) => {
      mocks.locate.mockRejectedValue(
        new Error('Task execution failed', {
          cause: new Error(
            `Task stopped: the planning cycle limit (${limit}) has been reached.`,
          ),
        }),
      );
      const { directory } = await runBenchmark({
        testcases: [fixture()],
        models: [model],
        outputDirectory: await outputRoot(),
        locateMode: 'aiAct',
        retries: 2,
      });
      const result = await readResult(directory);

      expect(result.attempts).toHaveLength(1);
      expect(result.output).toMatchObject({
        type: 'ERROR',
        correct: false,
        error: { retryable: false },
      });
      expect(mocks.locate).toHaveBeenCalledTimes(1);
    },
  );

  it('limits global attempts across models and interleaves the models', async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const progress = rs.fn();
    const firstBatch: Promise<void> = new Promise((resolve) => {
      mocks.locate.mockImplementation(async (_prompt, agent) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(agent.options.modelConfig.MIDSCENE_MODEL_NAME);
        if (order.length === 2) resolve();
        // Concurrent image preparation may finish in either order. Hold both
        // attempts until the whole first batch has reached the model boundary.
        await firstBatch;
        active -= 1;
        return { center: [0.5, 0.5] };
      });
    });
    const { directory } = await runBenchmark({
      testcases: [fixture('a'), fixture('b'), fixture('c')],
      models: [model, { ...model, name: 'second', displayName: 'Second' }],
      outputDirectory: await outputRoot(),
      concurrency: 2,
      onProgress: progress,
    });
    expect(maxActive).toBe(2);
    expect(order.slice(0, 2).sort()).toEqual([model.name, 'second'].sort());
    expect(progress.mock.calls.map(([event]) => event.completed)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ completed: 6, total: 6 }),
    );
    for (const name of ['Test_model', 'Second'])
      expect(await readdir(path.join(directory, 'results', name))).toHaveLength(
        3,
      );
    expect(
      mocks.instances.map(
        (instance) => instance.options.modelConfig.MIDSCENE_MODEL_API_KEY,
      ),
    ).toEqual(Array(6).fill(model.apiKey));
  });

  it('aborts timed-out requests before starting another testcase or retry', async () => {
    const events: string[] = [];
    mocks.locate.mockImplementation(
      (prompt: string, _agent, abortSignal: AbortSignal) => {
        abortSignal.throwIfAborted();
        const instruction = prompt.split('\n').at(-1);
        events.push(`start ${instruction}`);
        return new Promise((_resolve, reject) => {
          abortSignal.addEventListener(
            'abort',
            () => {
              events.push(`abort ${instruction}`);
              reject(abortSignal.reason);
            },
            { once: true },
          );
        });
      },
    );
    const { directory } = await runBenchmark({
      testcases: ['a', 'b'].map((name) =>
        fixture(name, { instruction: { en: name, zh: name } }),
      ),
      models: [model],
      outputDirectory: await outputRoot(),
      concurrency: 1,
      retries: 1,
      timeoutMs: 50,
    });
    expect(events).toEqual([
      'start a',
      'abort a',
      'start b',
      'abort b',
      'start a',
      'abort a',
      'start b',
      'abort b',
    ]);
    for (const name of ['a', 'b']) {
      const { attempts } = await readResult(directory, name);
      expect(attempts).toMatchObject([
        { output: { error: { code: 'TIMEOUT' } } },
        { output: { error: { code: 'TIMEOUT' } } },
      ]);
    }
  });

  it('rejects duplicate identities and output directory collisions', async () => {
    const outputDirectory = await outputRoot();
    await expect(
      runBenchmark({
        testcases: [fixture()],
        models: [model, model],
        outputDirectory,
      }),
    ).rejects.toThrow('displayName');
    await expect(
      runBenchmark({
        testcases: [fixture()],
        models: [
          { ...model, displayName: 'a b' },
          { ...model, displayName: 'a?b' },
        ],
        outputDirectory,
      }),
    ).rejects.toThrow('collision');
    await expect(
      runBenchmark({
        testcases: [fixture(), fixture()],
        models: [model],
        outputDirectory,
      }),
    ).rejects.toThrow('Duplicate testcase');
    expect(mocks.locate).not.toHaveBeenCalled();
  });

  it('rejects model directories differing only by case before writing or calling a model', async () => {
    const outputDirectory = await outputRoot();
    await expect(
      runBenchmark({
        testcases: [fixture()],
        models: [
          { ...model, displayName: 'Foo' },
          { ...model, displayName: 'foo' },
        ],
        outputDirectory,
      }),
    ).rejects.toThrow('Model output directory collision (case-insensitive)');
    expect(await readdir(outputDirectory)).toEqual([]);
    expect(mocks.locate).not.toHaveBeenCalled();
  });

  it('rejects testcase snapshot directories differing only by case before writing or calling a model', async () => {
    const outputDirectory = await outputRoot();
    await expect(
      runBenchmark({
        testcases: [fixture('Foo'), fixture('foo')],
        models: [model],
        outputDirectory,
      }),
    ).rejects.toThrow(
      'Testcase snapshot directory collision (case-insensitive)',
    );
    expect(await readdir(outputDirectory)).toEqual([]);
    expect(mocks.locate).not.toHaveBeenCalled();
  });
});
