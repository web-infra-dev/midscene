import type { TModelFamily } from '@midscene/shared/env';
import { isOpenRouter } from '../model-adapter/is-openrouter';
import { buildOpenRouterReasoningParams } from '../model-adapter/openrouter-reasoning';
import type {
  ChatCompletionCallContext,
  ChatCompletionParamsResult,
  ModelAdapterDefinition,
} from '../model-adapter/types';

const minimumReasoningEffort = 'minimal';
const defaultEnabledReasoningEffort = 'medium';

const buildMuseEmberChatCompletionParams = ({
  baseURL,
  midsceneDefaults,
  userConfig,
}: ChatCompletionCallContext): ChatCompletionParamsResult => {
  const { reasoningEnabled = false, reasoningEffort, temperature } = userConfig;
  const modelSpecificConfig: Record<string, unknown> = {};
  if (isOpenRouter(baseURL)) {
    Object.assign(
      modelSpecificConfig,
      buildOpenRouterReasoningParams(userConfig, {
        type: 'effort',
        disabledEffort: minimumReasoningEffort,
        defaultEnabledEffort: defaultEnabledReasoningEffort,
      }),
    );
  } else {
    if (reasoningEnabled !== 'default') {
      modelSpecificConfig.reasoning_effort = reasoningEnabled
        ? (reasoningEffort ?? defaultEnabledReasoningEffort)
        : minimumReasoningEffort;
    }
  }

  return {
    config: {
      ...midsceneDefaults,
      temperature: temperature ?? midsceneDefaults.temperature,
      ...modelSpecificConfig,
    },
  };
};

export const museEmberAdapters = {
  'muse-ember': {
    supportedProtocols: ['openai-chat'],
    chatCompletion: {
      buildChatCompletionParams: buildMuseEmberChatCompletionParams,
    },
  },
} satisfies Pick<Record<TModelFamily, ModelAdapterDefinition>, 'muse-ember'>;
