import type { TModelFamily } from '@midscene/shared/env';
import { isOpenRouter } from '../model-adapter/is-openrouter';
import { buildOpenRouterReasoningParams } from '../model-adapter/openrouter-reasoning';
import type {
  ChatCompletionCallContext,
  ChatCompletionParamsResult,
  ModelAdapterDefinition,
} from '../model-adapter/types';

const buildManinaChatCompletionParams = ({
  baseURL,
  midsceneDefaults,
  userConfig,
}: ChatCompletionCallContext): ChatCompletionParamsResult => {
  const reasoningConfig: Record<string, unknown> = {};

  if (isOpenRouter(baseURL)) {
    Object.assign(reasoningConfig, buildOpenRouterReasoningParams(userConfig));
  }

  return {
    config: {
      ...midsceneDefaults,
      temperature: userConfig.temperature ?? 0,
      ...reasoningConfig,
    },
  };
};

export const maninaAdapters = {
  manina: {
    allowedTaskTypes: ['locate'],
    chatCompletion: {
      buildChatCompletionParams: buildManinaChatCompletionParams,
    },
    locate: {
      element: {
        resultFormat: {
          resultKey: 'bbox_2d',
          coordinates: {
            shape: 'bbox',
            order: 'xy',
            normalizedBy: 1000,
            rounding: 'round',
          },
        },
      },
    },
  },
} satisfies Pick<Record<TModelFamily, ModelAdapterDefinition>, 'manina'>;
