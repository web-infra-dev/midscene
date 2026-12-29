import type { TModelFamily } from '@midscene/shared/env';
import type { ModelAdapterDefinition } from '../model-adapter/types';

export const echoAdapters = {
  'midscene-echo': {
    allowedTaskTypes: ['replay-locate'],
    chatCompletion: {
      // Echo accepts a fixed matching prompt without generation controls.
      buildChatCompletionParams: () => ({ config: {} }),
    },
  },
} satisfies Pick<Record<TModelFamily, ModelAdapterDefinition>, 'midscene-echo'>;
