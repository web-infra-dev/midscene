import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { type AIUsageInfo, Agent } from '@midscene/core';
import { type ActionTapParam, defineActionTap } from '@midscene/core/device';
import { encodedImageInfoOfBuffer } from '@midscene/shared/img';
import { deepFreeze, isPlainObject, sortBy, sum, sumBy } from 'es-toolkit';
import PQueue from 'p-queue';
import pRetry, { AbortError } from 'p-retry';
import { z } from 'zod';
import { version as midsceneVersion } from '../../../package.json';
import { mergeReportMeta } from './metadata';
import {
  type AttemptResult,
  type LoadedTestcase,
  type LocateMode,
  type ModelCallConfig,
  type Profile,
  type ReportMetaInput,
  defaultLocateMode,
  modelCallConfigSchema,
  outputSchema,
  resultSchema,
} from './schemas';
import {
  cloneLoadedTestcases,
  imageFilename,
  validateLoadedTestcase,
  writeTestcaseSnapshot,
} from './testcase';

type Output = AttemptResult['output'];
type CapturedTap = { locate?: ActionTapParam['locate'] };
const targetAbsentReason = 'target_absent';
const usageNote =
  'SDK normalizes missing provider usage fields to zero. Reported usage and calls may be partial; completeness cannot be verified.';
type ObservedCall = {
  snapshotId?: string;
  input?: number;
  output?: number;
  total?: number;
  cached?: number;
  durationMs?: number;
  status?: number;
};
const validCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function responseSnapshotId(
  body: unknown,
  headers?: Headers,
  extraBody?: ModelCallConfig['extraBody'],
): string | undefined {
  const response = isPlainObject(body) ? body : {};
  const explicit: unknown[] = [
    headers?.get('x-model-snapshot-id'),
    headers?.get('x-model-version'),
  ];
  for (const field of [
    'snapshotId',
    'snapshot_id',
    'modelVersion',
    'model_version',
  ]) {
    if (response[field] !== extraBody?.[field]) explicit.push(response[field]);
    for (const key of ['metadata', 'meta']) {
      const metadata = response[key];
      const sent = extraBody?.[key];
      if (
        isPlainObject(metadata) &&
        metadata[field] !== (isPlainObject(sent) ? sent[field] : undefined)
      )
        explicit.push(metadata[field]);
    }
  }
  // Generic response.model values often identify a deployment or a rolling alias.
  // Only an identifiable release, revision or digest can establish a snapshot here.
  const revision =
    /(?:^|[-_./:@])(?:\d{4}-\d{2}-\d{2}|\d{8}|\d{6}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|0\d{2}|[a-f\d]{7,64}|(?:rev(?:ision)?|build|snapshot)[-_.]?[a-z\d]+)$/i;
  return [...explicit, response.model].find((value, index): value is string => {
    if (
      typeof value !== 'string' ||
      !/^[\w][\w./:@+-]{0,199}$/.test(value) ||
      value.includes('://') ||
      /(?:^|[-_./:])(?:latest|rolling|ptu\d*|deployment|endpoint|ep)(?:$|[-_./:])/i.test(
        value,
      )
    )
      return false;
    return index < explicit.length || revision.test(value);
  });
}

function usageProfile(
  usages: AIUsageInfo[],
  calls: ObservedCall[],
  durationMs: number,
  family: ModelCallConfig['family'],
  output: Output,
): Profile {
  const observed = calls.length > 0;
  const samples: ObservedCall[] = observed
    ? calls
    : usages.map((usage) => ({
        snapshotId: responseSnapshotId({ model: usage.response_model_name }),
        input: usage.prompt_tokens,
        output: usage.completion_tokens,
        total: usage.total_tokens,
        cached: usage.cached_input,
        durationMs: usage.time_cost,
      }));
  if (!samples.length) return { durationMs, usageStatus: 'missing' };
  // System One validates input/output usage; other SDK callbacks may hide missing fields.
  const complete =
    (observed || (family === 'jev' && output.type !== 'ERROR')) &&
    samples.every(
      (sample) =>
        validCount(sample.input) &&
        validCount(sample.output) &&
        validCount(sample.total),
    );
  const hasUsage = samples.some(
    (sample) =>
      validCount(sample.input) ||
      validCount(sample.output) ||
      validCount(sample.total),
  );
  const profiling: Profile = {
    durationMs,
    calls: samples.length,
    usageStatus: complete
      ? 'complete'
      : observed && !hasUsage
        ? 'missing'
        : 'partial',
  };
  const snapshotIds = [
    ...new Set(
      samples.flatMap(({ snapshotId }) => (snapshotId ? [snapshotId] : [])),
    ),
  ];
  if (snapshotIds.length) profiling.snapshotIds = snapshotIds;
  const fields = {
    totalPromptTokens: 'input',
    totalCompletionTokens: 'output',
    totalTokens: 'total',
    totalCachedInput: 'cached',
    totalTimeCostMs: 'durationMs',
  } as const;
  for (const [target, source] of Object.entries(fields)) {
    const values = samples.map((sample) => sample[source]).filter(validCount);
    if (values.length) profiling[target as keyof typeof fields] = sum(values);
  }
  if (!complete)
    profiling.usageNote = observed
      ? 'One or more observed requests did not provide complete token usage. Known values are partial totals.'
      : usageNote;
  return profiling;
}

function errorOutput(error: unknown, httpStatus?: number): Output {
  const details =
    error && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : {};
  const chain: Record<string, unknown>[] = [];
  let cursor: unknown = details;
  while (cursor && typeof cursor === 'object' && chain.length < 6) {
    chain.push(cursor as Record<string, unknown>);
    cursor = (cursor as Record<string, unknown>).cause;
  }
  const code = chain
    .map((item) => item.code)
    .find((value) => typeof value === 'string');
  const status =
    httpStatus ??
    chain
      .map((item) => item.status)
      .find((value) => typeof value === 'number') ??
    Number(
      chain
        .map((item) => String(item.message ?? ''))
        .join(' ')
        .match(/Jev request failed \((\d{3})\)/)?.[1],
    );
  const deterministic =
    chain.some((item) =>
      /Task stopped: the planning cycle limit \(\d+\) has been reached\./.test(
        String(item.message ?? ''),
      ),
    ) ||
    (typeof status === 'number' &&
      [400, 401, 403, 404, 405, 422].includes(status)) ||
    chain.some((item) =>
      /authentication|permission|invalid_api_key|invalid_parameter|unsupported_model|model_not_found/i.test(
        `${item.name ?? ''} ${item.code ?? ''}`,
      ),
    );
  const message = error instanceof Error ? error.message : String(error);
  return {
    type: 'ERROR',
    correct: false,
    error: {
      name: typeof details.name === 'string' ? details.name : 'Error',
      message: message || 'Model execution failed',
      ...(typeof code === 'string' ? { code } : {}),
      retryable: !deterministic,
    },
  };
}

async function locateWithAiAct(
  agent: Agent,
  testcase: LoadedTestcase['testcase'],
  abortSignal: AbortSignal,
  capturedTap: CapturedTap,
) {
  const { instruction, instructionLanguage } = testcase;
  const task =
    instructionLanguage === 'zh'
      ? `点击以下指令指向的元素，只点击一次：\n${instruction.zh}`
      : `Tap the element described by the following instruction once:\n${instruction.en}`;
  const context =
    instructionLanguage === 'zh'
      ? `如果当前截图中没有符合指令描述的元素，不要猜测点击位置，也不要用相似元素代替。将任务标记为未成功并结束；结束原因只填 ${targetAbsentReason}，不附加解释。`
      : `If no element in the current screenshot matches the instruction, do not guess where to tap or substitute a similar element. Mark the task as unsuccessful and end it. Use only ${targetAbsentReason} as the reason for ending the task, without any additional explanation.`;
  await agent
    .aiAct(task, { abortSignal, cacheable: false, context })
    .catch((error: unknown) => {
      if (
        !capturedTap.locate ||
        !(error instanceof Error) ||
        !error.message.startsWith(
          'Task stopped: the planning cycle limit (0) has been reached.',
        )
      ) {
        throw error;
      }
    });
  if (!capturedTap.locate) {
    throw new Error('aiAct did not produce a resolved Tap');
  }
  return capturedTap.locate;
}

export async function runTestcase({
  testcase: supplied,
  model: suppliedModel,
  locateMode = defaultLocateMode,
  timeoutMs = 60_000,
}: {
  testcase: LoadedTestcase;
  model: ModelCallConfig;
  locateMode?: LocateMode;
  timeoutMs?: number;
}): Promise<AttemptResult> {
  const startTime = Date.now();
  const startedAt = performance.now();
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error('timeoutMs must be positive and finite');
  const captured = cloneLoadedTestcases([supplied])[0];
  const model = modelCallConfigSchema.parse(structuredClone(suppliedModel));
  const controller = new AbortController();
  const usages: AIUsageInfo[] = [];
  const calls: ObservedCall[] = [];
  let validated = false;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutOutput: Output = {
    type: 'ERROR',
    correct: false,
    error: {
      name: 'TimeoutError',
      code: 'TIMEOUT',
      message: `Attempt exceeded timeoutMs (${timeoutMs}ms)`,
      retryable: true,
    },
  };
  const timeout = new Promise<undefined>((resolve) => {
    const check = () => {
      const remaining = timeoutMs - (performance.now() - startedAt);
      if (remaining <= 0) resolve(undefined);
      else timer = setTimeout(check, Math.ceil(remaining));
    };
    check();
  });
  // Both branches resolve, so a rejection arriving after timeout is always handled.
  const work = (async (): Promise<Output> => {
    const record = await validateLoadedTestcase(captured);
    validated = true;
    if (settled || performance.now() - startedAt >= timeoutMs)
      return timeoutOutput;
    const { testcase } = record;
    const image = record.files[imageFilename(testcase)];
    const { width, height } = encodedImageInfoOfBuffer(image);
    const shrink =
      model.family === 'jev' ? Math.max(1, width / 1568, height / 1568) : 1;
    const capturedTap: CapturedTap = {};
    const tap =
      locateMode === 'aiAct'
        ? {
            ...defineActionTap(async () => {}),
            delayBeforeRunner: 0,
            delayAfterRunner: 0,
          }
        : undefined;
    const agent = new Agent(
      {
        interfaceType: 'static',
        actionSpace: () => (tap ? [tap] : []),
        ...(tap && {
          beforeInvokeAction: async (name: string, param: ActionTapParam) => {
            if (name === tap.name) {
              capturedTap.locate ??= structuredClone(param.locate);
            }
          },
        }),
        screenshotBase64: async () =>
          `data:image/${testcase.reference.image.format};base64,${image.toString('base64')}`,
        size: async () => ({ width, height }),
      },
      {
        generateReport: false,
        ...(tap && { replanningCycleLimit: 0 }),
        screenshotShrinkFactor: shrink,
        modelConfig: {
          MIDSCENE_MODEL_BASE_URL: model.baseUrl,
          MIDSCENE_MODEL_API_KEY: model.apiKey,
          MIDSCENE_MODEL_FAMILY: model.family,
          MIDSCENE_MODEL_NAME: model.name,
          MIDSCENE_MODEL_RETRY_COUNT: '0',
          MIDSCENE_MODEL_STREAM_MODE: 'non-stream',
          ...(model.protocol
            ? { MIDSCENE_MODEL_PROTOCOL: model.protocol }
            : {}),
          ...(model.reasoningEnabled !== undefined
            ? {
                MIDSCENE_MODEL_REASONING_ENABLED: String(
                  model.reasoningEnabled,
                ),
              }
            : {}),
          ...(model.extraBody
            ? {
                MIDSCENE_MODEL_EXTRA_BODY_JSON: JSON.stringify(model.extraBody),
              }
            : {}),
        },
        onLLMUsage: (usage) => {
          if (!settled) usages.push(structuredClone(usage));
        },
        createOpenAIClient: async (client, options) => {
          const transport = options.fetch as typeof fetch;
          if (typeof transport !== 'function')
            throw new Error('SDK did not provide its request transport');
          return client.withOptions({
            maxRetries: 0,
            fetch: async (
              input: Parameters<typeof fetch>[0],
              init: Parameters<typeof fetch>[1],
            ) => {
              const call: ObservedCall = {};
              const requestStarted = performance.now();
              if (!settled) calls.push(call);
              const response = await transport(input, init);
              if (!settled) call.status = response.status;
              try {
                const body: unknown = await response
                  .clone()
                  .json()
                  .catch(() => undefined);
                if (!settled && response.ok)
                  call.snapshotId = responseSnapshotId(
                    body,
                    response.headers,
                    model.extraBody,
                  );
                if (
                  !settled &&
                  body &&
                  typeof body === 'object' &&
                  'usage' in body &&
                  body.usage &&
                  typeof body.usage === 'object'
                ) {
                  const usage = body.usage as Record<string, unknown>;
                  const input = usage.prompt_tokens ?? usage.input_tokens;
                  const output = usage.completion_tokens ?? usage.output_tokens;
                  if (validCount(input)) call.input = input;
                  if (validCount(output)) call.output = output;
                  if (validCount(usage.total_tokens))
                    call.total = usage.total_tokens;
                  const details =
                    usage.prompt_tokens_details ?? usage.input_tokens_details;
                  if (
                    details &&
                    typeof details === 'object' &&
                    'cached_tokens' in details &&
                    validCount(details.cached_tokens)
                  )
                    call.cached = details.cached_tokens;
                }
              } catch {
                // The SDK owns response parsing; lack of readable usage is recorded as unknown.
              }
              if (!settled)
                call.durationMs = performance.now() - requestStarted;
              return response;
            },
          });
        },
      },
    );
    try {
      const located =
        locateMode === 'aiAct'
          ? await locateWithAiAct(
              agent,
              testcase,
              controller.signal,
              capturedTap,
            )
          : await agent.aiLocate(
              testcase.instruction[testcase.instructionLanguage],
              { abortSignal: controller.signal },
            );
      const scaleX = width / Math.round(width / shrink);
      const scaleY = height / Math.round(height / shrink);
      if (
        !located.center ||
        located.center.some((value) => !Number.isFinite(value))
      ) {
        throw new Error('Model returned an invalid locate point');
      }
      const center: [number, number] = [
        located.center[0] * scaleX,
        located.center[1] * scaleY,
      ];
      const gt = testcase.groundTruth;
      return outputSchema.parse({
        type: 'POINT',
        center,
        correct:
          gt !== 'REFUSAL' &&
          center[0] >= gt[3] &&
          center[0] <= gt[1] &&
          center[1] >= gt[0] &&
          center[1] <= gt[2],
        ...(located.rect
          ? {
              rect: {
                left: located.rect.left * scaleX,
                top: located.rect.top * scaleY,
                width: located.rect.width * scaleX,
                height: located.rect.height * scaleY,
              },
            }
          : {}),
        ...(located.dpr !== undefined ? { dpr: located.dpr } : {}),
      });
    } catch (error) {
      const refused =
        locateMode === 'aiAct'
          ? !capturedTap.locate &&
            agent.dump.executions.some(({ tasks }) =>
              tasks.some(
                (task) =>
                  task.type === 'Planning' &&
                  task.subType === 'Plan' &&
                  task.status === 'failed' &&
                  task.output?.finalizeSuccess === false &&
                  task.output?.output === targetAbsentReason,
              ),
            )
          : error !== null &&
            typeof error === 'object' &&
            'locateOutcome' in error &&
            error.locateOutcome === 'not-found';
      if (refused) {
        return {
          type: 'REFUSAL',
          correct: testcase.groundTruth === 'REFUSAL',
        };
      }
      throw error;
    } finally {
      await agent.destroy();
    }
  })().catch((error) => {
    const output = errorOutput(error, calls[calls.length - 1]?.status);
    if (!validated && output.error) output.error.retryable = false;
    return output;
  });
  const output = await Promise.race([work, timeout]);
  const durationMs = performance.now() - startedAt;
  settled = true;
  clearTimeout(timer);
  const finalOutput: Output =
    !output || durationMs >= timeoutMs ? timeoutOutput : output;
  if (finalOutput === timeoutOutput) controller.abort();
  return deepFreeze({
    output: finalOutput,
    profiling: {
      startTime,
      ...usageProfile(usages, calls, durationMs, model.family, finalOutput),
    },
  });
}

function aggregateProfiles(attempts: AttemptResult[]): Profile {
  const profile: Profile = {
    startTime: attempts[0].profiling.startTime,
    durationMs: sumBy(attempts, (attempt) => attempt.profiling.durationMs),
    usageStatus: attempts.every(
      (attempt) => attempt.profiling.usageStatus === 'complete',
    )
      ? 'complete'
      : attempts.every((attempt) => attempt.profiling.usageStatus === 'missing')
        ? 'missing'
        : 'partial',
  };
  const snapshotIds = [
    ...new Set(
      attempts.flatMap(({ profiling }) => profiling.snapshotIds ?? []),
    ),
  ];
  if (snapshotIds.length) profile.snapshotIds = snapshotIds;
  for (const key of [
    'totalPromptTokens',
    'totalCompletionTokens',
    'totalTokens',
    'totalCachedInput',
    'totalTimeCostMs',
    'calls',
  ] as const) {
    const values = attempts.flatMap((attempt) =>
      attempt.profiling[key] === undefined ? [] : [attempt.profiling[key]],
    );
    if (values.length) profile[key] = sum(values);
  }
  if (profile.usageStatus === 'partial') profile.usageNote = usageNote;
  return profile;
}

export type BenchmarkProgress = {
  completed: number;
  total: number;
  model: string;
  testcase: string;
  status: Output['type'];
  correct: boolean;
  profiling: Profile;
  attemptCount: number;
  error?: Output['error'];
};

export async function runBenchmark({
  testcases: supplied,
  models: suppliedModels,
  meta: suppliedMeta,
  datasetLicense,
  outputDirectory,
  locateMode = defaultLocateMode,
  concurrency = 64,
  retries = 2,
  timeoutMs = 60_000,
  onProgress,
}: {
  testcases: LoadedTestcase[];
  models: ModelCallConfig[];
  meta?: ReportMetaInput;
  datasetLicense?: string;
  outputDirectory: string;
  locateMode?: LocateMode;
  concurrency?: number;
  retries?: number;
  timeoutMs?: number;
  onProgress?: (progress: BenchmarkProgress) => void;
}): Promise<{ directory: string }> {
  // Capture every caller-owned reference before the first asynchronous boundary.
  const captured = cloneLoadedTestcases(supplied);
  const models = suppliedModels.map((model) => {
    const parsed = modelCallConfigSchema.parse(structuredClone(model));
    const displayName = parsed.displayName ?? parsed.name;
    const directory = displayName.replace(/^\.+$|[^a-zA-Z0-9._-]/g, '_');
    return { ...parsed, displayName, directory };
  });
  const meta =
    suppliedMeta === undefined ? undefined : structuredClone(suppliedMeta);
  if (!models.length) throw new Error('At least one model is required');
  if (new Set(models.map((model) => model.displayName)).size !== models.length)
    throw new Error('Duplicate model displayName');
  if (
    new Set(models.map((model) => model.directory.toLowerCase())).size !==
    models.length
  )
    throw new Error('Model output directory collision (case-insensitive)');
  if (typeof outputDirectory !== 'string' || !outputDirectory)
    throw new Error('outputDirectory is required');
  z.number().finite().int().positive().parse(concurrency);
  z.number().finite().int().nonnegative().parse(retries);
  z.number().finite().positive().parse(timeoutMs);
  const [testcases, metadata] = await Promise.all([
    Promise.all(captured.map((record) => validateLoadedTestcase(record))).then(
      (records) => sortBy(records, [(record) => record.testcase.name]),
    ),
    mergeReportMeta(meta),
  ]);
  if (
    new Set(testcases.map((record) => record.testcase.name)).size !==
    testcases.length
  )
    throw new Error('Duplicate testcase names');
  if (
    new Set(testcases.map((record) => record.testcase.name.toLowerCase()))
      .size !== testcases.length
  )
    throw new Error('Testcase snapshot directory collision (case-insensitive)');
  const evaluationId = String(Date.now());
  const directory = path.resolve(outputDirectory, evaluationId);
  const tasks = testcases.flatMap((record) =>
    models.map(({ directory: modelDirectory, ...model }) => ({
      model,
      modelDirectory,
      record,
    })),
  );
  const writeJson = (filename: string, value: unknown) =>
    writeFile(
      path.join(directory, filename),
      `${JSON.stringify(value, null, 2)}\n`,
    );
  await mkdir(path.resolve(outputDirectory), { recursive: true });
  await mkdir(directory);
  if (datasetLicense !== undefined)
    await writeFile(path.join(directory, 'LICENSE'), datasetLicense);
  const snapshotDirectory = path.join(directory, 'testcases');
  await Promise.all(
    testcases.map((record) => writeTestcaseSnapshot(snapshotDirectory, record)),
  );
  await writeJson('meta.json', {
    evaluationId,
    ...metadata,
    locateMode,
    models: Object.fromEntries(
      models.map((model) => [
        model.displayName,
        {
          ...metadata.models?.[model.displayName],
          name: model.name,
          family: model.family,
          displayName: model.displayName,
          protocol: model.protocol,
          reasoningEnabled: model.reasoningEnabled,
        },
      ]),
    ),
  });
  await Promise.all(
    models.map((model) =>
      mkdir(path.join(directory, 'results', model.directory), {
        recursive: true,
      }),
    ),
  );
  const queue = new PQueue({ concurrency });
  let completed = 0;
  const pending = tasks.map(async ({ model, modelDirectory, record }) => {
    const attempts: AttemptResult[] = [];
    try {
      await pRetry(
        async () => {
          const attempt = await queue.add(() =>
            runTestcase({
              testcase: record,
              model,
              locateMode,
              timeoutMs,
            }),
          );
          if (!attempt) throw new Error('Queue returned no attempt');
          attempts.push(attempt);
          if (attempt.output.type === 'ERROR') {
            const error = new Error(
              attempt.output.error?.message ?? 'Execution failed',
            );
            if (!attempt.output.error?.retryable) throw new AbortError(error);
            throw error;
          }
        },
        { retries, minTimeout: 0 },
      );
    } catch (error) {
      if (!attempts.length) throw error;
    }
    const result = resultSchema.parse({
      schemaVersion: 1,
      midsceneVersion,
      consistency: { testcaseSha256: record.testcaseSha256 },
      input: {
        testcase: record.testcase.name,
        model: model.name,
        family: model.family,
        displayName: model.displayName,
        platform: record.testcase.platform,
        instruction:
          record.testcase.instruction[record.testcase.instructionLanguage],
        groundTruth: record.testcase.groundTruth,
      },
      output: attempts[attempts.length - 1].output,
      profiling: aggregateProfiles(attempts),
      attempts,
    });
    await writeJson(
      path.join('results', modelDirectory, `${record.testcase.name}.json`),
      result,
    );
    completed += 1;
    onProgress?.(
      structuredClone({
        completed,
        total: tasks.length,
        model: model.displayName,
        testcase: record.testcase.name,
        status: result.output.type,
        correct: result.output.correct,
        profiling: result.profiling,
        attemptCount: result.attempts.length,
        ...(result.output.error ? { error: result.output.error } : {}),
      }),
    );
  });
  const settled = await Promise.allSettled(pending);
  const failed = settled.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  return { directory };
}
