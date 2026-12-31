import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller';
import type { AIUsageInfo } from '@/types';
import {
  DEFAULT_ECHO_TIMEOUT_MS,
  type EchoMatchRequest,
  type EchoMatchResult,
  type MatchEchoOptions,
  matchEcho,
} from '@midscene/echo';
import type { IModelConfig } from '@midscene/shared/env';

export {
  DEFAULT_ECHO_MAX_CANDIDATES,
  DEFAULT_ECHO_TIMEOUT_MS,
  ECHO_CONTROL_TYPES,
  ECHO_SPATIAL_RELATIONS,
  type EchoBbox,
  type EchoControlType,
  type EchoImageSize,
  type EchoMatchImageSizes,
  type EchoMatchItem,
  type EchoMatchPayload,
  type EchoMatchRequest,
  type EchoMatchResponse,
  type EchoMatchResult,
  type EchoMatchStatus,
  type EchoPoint,
  type EchoQueryTarget,
  type EchoReferenceAnchor,
  type EchoSpatialRelation,
  type EchoUsage,
  type MatchEchoOptions,
} from '@midscene/echo';

function buildEchoRuntimeConfig(config: IModelConfig): IModelConfig {
  if (config.authMode && config.authMode !== 'api-key') {
    throw new Error('Echo only supports API key authentication');
  }
  // Keep the two images and the query payload intact, even with extra body fields.
  const { model, messages, ...extraBody } = config.extraBody ?? {};
  return {
    ...config,
    protocol: 'openai-chat',
    timeout: config.timeout ?? DEFAULT_ECHO_TIMEOUT_MS,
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
  };
}

export async function _matchEcho(
  config: IModelConfig,
  request: EchoMatchRequest,
  options?: MatchEchoOptions & {
    executionId?: string;
    onUsage?: (usage: AIUsageInfo) => void;
  },
): Promise<EchoMatchResult> {
  const runtimeConfig = buildEchoRuntimeConfig(config);
  return matchEcho(
    request,
    async ({
      reference_image,
      current_image,
      payload,
      options: transportOptions,
    }) => {
      const runtime = getModelRuntime(runtimeConfig);
      const { content: rawContent, rawUsage: usage } = await callGenerativeAI(
        [
          {
            role: 'user',
            content: [
              { type: 'image', url: reference_image },
              { type: 'image', url: current_image },
              { type: 'text', text: JSON.stringify(payload) },
            ],
          },
        ],
        {
          ...runtime,
          executionId: options?.executionId,
          onUsage: options?.onUsage,
        },
        {
          stream: false,
          abortSignal: transportOptions?.signal,
        },
      );
      return { rawContent, usage };
    },
    options?.signal || options?.currentImageSize
      ? {
          signal: options.signal,
          currentImageSize: options.currentImageSize,
        }
      : undefined,
  );
}
