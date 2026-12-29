import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller';
import type { AIUsageInfo } from '@/types';
import {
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
  type MatchEchoOptions,
} from '@midscene/echo';

export async function _matchEcho(
  config: IModelConfig,
  request: EchoMatchRequest,
  options?: MatchEchoOptions & { executionId?: string },
): Promise<EchoMatchResult<AIUsageInfo>> {
  return matchEcho<AIUsageInfo>(
    config,
    request,
    async ({
      config: runtimeConfig,
      reference_image,
      current_image,
      payload,
      options: transportOptions,
    }) => {
      const runtime = getModelRuntime(runtimeConfig);
      const { content: rawResponse, usage } = await callGenerativeAI(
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
        { ...runtime, executionId: options?.executionId },
        {
          stream: false,
          abortSignal: transportOptions?.signal,
        },
      );
      return { rawResponse, usage };
    },
    options?.signal ? { signal: options.signal } : undefined,
  );
}
