import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller';
import type { IModelConfig } from '@midscene/shared/env';
import {
  constrainBase64ImageToMaxSize,
  imageInfoOfBase64,
} from '@midscene/shared/img';

export async function matchEcho(
  config: IModelConfig,
  reference: string,
  current: string,
  point: { x: number; y: number },
  options?: { executionId: string; signal?: AbortSignal },
) {
  const startedAt = performance.now();
  const [ref, cur, originalRef, originalCur] = await Promise.all([
    constrainBase64ImageToMaxSize(reference, { maxSize: 1920 }),
    constrainBase64ImageToMaxSize(current, { maxSize: 1920 }),
    imageInfoOfBase64(reference),
    imageInfoOfBase64(current),
  ]);
  const [refSize, curSize] = await Promise.all([
    imageInfoOfBase64(ref),
    imageInfoOfBase64(cur),
  ]);
  const request = {
    max_candidates: 5,
    ref_point: {
      x: (point.x * refSize.width) / originalRef.width,
      y: (point.y * refSize.height) / originalRef.height,
    },
  };
  // Keep the two images and the reference point together, even with extra body fields.
  const { model, messages, ...extraBody } = config.extraBody ?? {};
  const runtime = getModelRuntime({
    ...config,
    protocol: 'openai-chat',
    timeout: config.timeout ?? 60_000,
    extraBody,
    // The OpenAI SDK otherwise falls back to OPENAI_API_KEY on keyless endpoints.
    openaiApiKey: config.openaiApiKey ?? '',
    openaiExtraConfig: {
      ...config.openaiExtraConfig,
      defaultHeaders: {
        ...(!config.openaiApiKey && { Authorization: null }),
        ...(config.openaiExtraConfig?.defaultHeaders as
          | Record<string, string>
          | undefined),
      },
    },
  });
  const { content: rawResponse, usage } = await callGenerativeAI(
    [
      {
        role: 'user',
        content: [
          { type: 'image', url: ref },
          { type: 'image', url: cur },
          { type: 'text', text: JSON.stringify(request) },
        ],
      },
    ],
    { ...runtime, executionId: options?.executionId },
    {
      stream: false,
      abortSignal: options?.signal,
    },
  );
  const rawResult = JSON.parse(rawResponse);
  // Cloud deployments use alternate refusal names. Preserve the wire status
  // while normalizing the refusal categories for Replay.
  const status =
    rawResult.status === 'NO_MATCH'
      ? 'NOT_FOUND'
      : rawResult.status === 'UNRECOGNIZABLE_REF'
        ? 'INVALID_REFERENCE'
        : rawResult.status;
  const result =
    status === rawResult.status
      ? rawResult
      : { ...rawResult, rawStatus: rawResult.status, status };
  if (
    ![
      'MATCH',
      'NOT_FOUND',
      'AMBIGUOUS',
      'UNCERTAIN',
      'INVALID_REFERENCE',
    ].includes(result.status)
  ) {
    throw new Error(`Invalid Echo status: ${result.status}`);
  }
  // Candidate coordinates are diagnostic only; never promote one to MATCH.
  if (result.candidates !== undefined) {
    if (!Array.isArray(result.candidates)) {
      throw new Error('Echo returned invalid candidates');
    }
    result.candidates = result.candidates.map(
      (candidate: { point: { x: number; y: number } }) => {
        const point = candidate.point;
        if (
          !point ||
          !Number.isFinite(point.x) ||
          !Number.isFinite(point.y) ||
          point.x < 0 ||
          point.y < 0 ||
          point.x >= curSize.width ||
          point.y >= curSize.height
        ) {
          throw new Error('Echo returned an invalid candidate point');
        }
        const x = (point.x * originalCur.width) / curSize.width;
        const y = (point.y * originalCur.height) / curSize.height;
        return { ...candidate, point: { x, y }, x, y };
      },
    );
  }
  if (result.status !== 'MATCH') {
    return {
      ...result,
      request,
      rawResponse,
      usage,
      point: null,
      clientElapsedMs: performance.now() - startedAt,
    };
  }
  if (
    !result.point ||
    !Number.isFinite(result.point.x) ||
    !Number.isFinite(result.point.y) ||
    result.point.x < 0 ||
    result.point.y < 0 ||
    result.point.x >= curSize.width ||
    result.point.y >= curSize.height
  ) {
    throw new Error('Echo returned an invalid match point');
  }
  return {
    ...result,
    request,
    rawResponse,
    usage,
    point: {
      x: (result.point.x * originalCur.width) / curSize.width,
      y: (result.point.y * originalCur.height) / curSize.height,
    },
    clientElapsedMs: performance.now() - startedAt,
  };
}
