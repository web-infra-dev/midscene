import { type TUserPrompt, userPromptToMultimodalPrompt } from '@/common';
import {
  type ImagePreprocessPolicy,
  type PreparedModelImage,
  prepareModelImage,
} from '../../model-adapter/image-preprocess';
import {
  type LocateMessages,
  type LocatePromptOrder,
  buildLocateMessages,
} from '../../model-adapter/locate-prompt-order';
import type { ModelRuntime } from '../../models';
import { imageDimensionsPrompt } from '../../prompt/image-dimensions';
import { multimodalPromptToMessages } from '../../shared/multimodal-prompt';

export async function prepareLocateModelInput({
  locateImage,
  targetDescription,
  systemPrompt,
  userPrompt,
  imagePreprocess,
  promptOrder,
  includeImageDimensions = false,
}: {
  locateImage: {
    imageBase64: string;
    width: number;
    height: number;
  };
  targetDescription: TUserPrompt;
  systemPrompt: string;
  userPrompt: string;
  imagePreprocess: ImagePreprocessPolicy;
  promptOrder: LocatePromptOrder;
  includeImageDimensions?: boolean;
}): Promise<{
  messages: LocateMessages;
  preparedImage: PreparedModelImage;
}> {
  const preparedImage = await prepareModelImage({
    imageBase64: locateImage.imageBase64,
    width: locateImage.width,
    height: locateImage.height,
    policy: imagePreprocess,
  });
  const referenceImageMessages = await multimodalPromptToMessages(
    userPromptToMultimodalPrompt(targetDescription),
  );
  const taskPrompt =
    userPrompt +
    imageDimensionsPrompt(includeImageDimensions, preparedImage.preparedSize);

  return {
    preparedImage,
    messages: buildLocateMessages(promptOrder, {
      instructions: systemPrompt,
      screenshot: preparedImage.imageBase64,
      task: taskPrompt,
      references: referenceImageMessages,
    }),
  };
}

export function formatLocateModelContext(modelRuntime: ModelRuntime): string {
  const { modelFamily, modelName } = modelRuntime.config;
  return `modelName=${modelName ?? 'unset'} modelFamily=${modelFamily ?? 'unset'}`;
}
