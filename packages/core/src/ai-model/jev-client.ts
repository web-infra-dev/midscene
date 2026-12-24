import type { IModelConfig } from '@midscene/shared/env';
import type { z } from 'zod';
import { getModelRuntime } from './models';
import { prepareJevImage } from './models/jev/image';
import { callSystemOneAI } from './service-caller/call-ai';
import { runWithAbortSignal } from './service-caller/request-timeout';
import {
  type SystemOneRequest,
  systemOneResponseSchema,
} from './service-caller/system-one/schema';
import type { AICallResult } from './service-caller/types';

export interface JevClientOptions {
  modelName?: string;
  baseURL?: string;
  apiKey?: string;
  /** Request timeout in milliseconds; 0 disables the request timeout. */
  timeoutMs?: number;
}
export type JevDecisionRequest = SystemOneRequest;
export type JevPreparedImages = Record<
  string,
  Awaited<ReturnType<typeof prepareJevImage>>
>;
export interface JevDecisionResult {
  model: string;
  answers: z.infer<typeof systemOneResponseSchema>['answers'];
  usage?: AICallResult['usage'];
  /** Exact validated model images; no implicit resizing or padding. */
  preparedImages: JevPreparedImages;
}
export interface JevClient {
  decide(
    request: JevDecisionRequest,
    options?: { signal?: AbortSignal },
  ): Promise<JevDecisionResult>;
}

/**
 * Independent System One client. Never resolves an Agent/default/insight model.
 *
 * @experimental Standalone Jev client and `MIDSCENE_JEV_MODEL_*` variables may
 * change or be deprecated in future releases.
 */
export function createJevClient(options: JevClientOptions = {}): JevClient {
  const env = typeof process === 'undefined' ? {} : process.env;
  const modelName = options.modelName ?? env.MIDSCENE_JEV_MODEL_NAME;
  const baseURL = options.baseURL ?? env.MIDSCENE_JEV_MODEL_BASE_URL;
  const apiKey = options.apiKey ?? env.MIDSCENE_JEV_MODEL_API_KEY;
  for (const [name, value] of [
    ['NAME', modelName],
    ['BASE_URL', baseURL],
    ['API_KEY', apiKey],
  ]) {
    if (!value?.trim())
      throw new Error(
        `Jev requires MIDSCENE_JEV_MODEL_${name} or the corresponding createJevClient option.`,
      );
  }
  const timeoutMs =
    options.timeoutMs ?? Number(env.MIDSCENE_JEV_MODEL_TIMEOUT ?? 60000);
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 0 ||
    (options.timeoutMs === undefined &&
      env.MIDSCENE_JEV_MODEL_TIMEOUT?.trim() === '')
  )
    throw new Error(
      'MIDSCENE_JEV_MODEL_TIMEOUT / timeoutMs must be a finite non-negative number.',
    );
  const config: IModelConfig = {
    modelName: modelName!.trim(),
    openaiBaseURL: baseURL!.trim(),
    openaiApiKey: apiKey!.trim(),
    modelFamily: 'jev',
    modelDescription: 'Independent Jev decision',
    // Low-level usage labels only; no ModelConfigManager slot is read.
    intent: 'default',
    slot: 'default',
    protocol: 'openai-chat',
    timeout: timeoutMs,
    retryCount: 0,
  };
  const runtime = getModelRuntime(config);
  return {
    async decide(request, { signal } = {}) {
      const preparedImages: JevPreparedImages = Object.create(null);
      try {
        signal?.throwIfAborted();
        for (const [name, image] of Object.entries(request.images ?? {})) {
          const prepare = () => prepareJevImage(image);
          preparedImages[name] = await (signal
            ? runWithAbortSignal(signal, prepare)
            : prepare());
        }
        signal?.throwIfAborted();
        const response = await callSystemOneAI(
          {
            ...request,
            images: Object.fromEntries(
              Object.entries(preparedImages).map(([name, image]) => [
                name,
                image.imageBase64,
              ]),
            ),
          },
          runtime,
          { abortSignal: signal },
        );
        // The System One transport has already validated answer types and choices.
        const result = systemOneResponseSchema.parse(
          JSON.parse(response.content),
        );
        return {
          model: result.model ?? config.modelName,
          answers: result.answers,
          usage: response.usage,
          preparedImages,
        };
      } catch (error) {
        if (
          signal?.aborted &&
          error === signal.reason &&
          Object.keys(preparedImages).length === 0
        ) {
          throw error;
        }
        if (error instanceof Error) {
          // Errors (especially signal.reason) can be shared by concurrent calls.
          // Keep each request's evidence on its own wrapper, never on the cause.
          const wrapped = new Error(error.message, { cause: error });
          wrapped.name = error.name;
          if ('status' in error) {
            Object.assign(wrapped, {
              status: (error as { status?: unknown }).status,
            });
          }
          throw Object.assign(wrapped, { preparedImages });
        }
        throw Object.assign(new Error(String(error), { cause: error }), {
          preparedImages,
        });
      }
    },
  };
}
