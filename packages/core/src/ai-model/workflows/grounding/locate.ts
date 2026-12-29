import { buildLocatePromptWithUserContext } from '@/agent/prompt-context';
import { ScreenshotItem } from '@/screenshot-item';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import type { TUserPrompt } from '../../../common';
import { userPromptToString } from '../../../common';
import { buildElementLocateSystemPrompt } from '../../prompt/locate';
import {
  AIResponseParseError,
  callGenerativeAI,
} from '../../service-caller/index';
import {
  callAiAndParseWithRetry,
  withSemanticRetryFeedback,
} from '../../service-caller/semantic-retry';
import { mapSearchAreaResultToOriginalResult } from './search-area-mapping';
import type {
  LocateModelResponse,
  LocateOptions,
  LocateRequest,
  LocateResult,
} from './types';
import { formatLocateModelContext, prepareLocateModelInput } from './utils';

const debugGrounding = getDebug('ai:grounding');

export { userPromptToString as extraTextFromUserPrompt } from '../../../common';

export async function AiLocateElement(
  options: LocateOptions & {
    targetElementDescription: TUserPrompt;
    userContext?: string;
  },
): Promise<LocateResult> {
  const { targetElementDescription, userContext, ...locateOptions } = options;
  assert(
    targetElementDescription,
    'cannot find the target element description',
  );

  const { uiContext } = locateOptions;
  const locateImage = locateOptions.searchConfig?.image ?? {
    imageBase64: await ScreenshotItem.loadBase64Async(uiContext.screenshot),
    width: uiContext.shotSize.width,
    height: uiContext.shotSize.height,
  };
  const locateRequest: LocateRequest = {
    targetElementDescription: buildLocatePromptWithUserContext(
      targetElementDescription,
      userContext,
    ),
    locateImage,
    options: locateOptions,
  };

  const locateAdapter = options.modelRuntime.adapter.locate;
  const locateFn =
    locateAdapter.kind === 'custom' ? locateAdapter.locateFn : genericLocate;
  const locateResponse = await locateFn(locateRequest);
  const {
    locatedPixelResult,
    rawResponse,
    rawAssistantOutput,
    usage,
    reasoningContent,
    errors = [],
    outcome,
  } = locateResponse;
  const baseLocateResult = {
    rawResponse,
    rawAssistantOutput,
    usage,
    reasoning_content: reasoningContent,
  };

  if (!locatedPixelResult) {
    return {
      parseResult: {
        element: undefined,
        errors,
        ...(outcome ? { outcome } : {}),
      },
      ...baseLocateResult,
    };
  }

  try {
    const mappedResult = mapSearchAreaResultToOriginalResult(
      locatedPixelResult,
      locateOptions.searchConfig?.mapping,
    );
    debugGrounding('center', mappedResult.center);

    return {
      parseResult: {
        element: {
          ...mappedResult,
          description: userPromptToString(targetElementDescription),
        },
        errors: [],
      },
      ...baseLocateResult,
    };
  } catch (error) {
    const msg =
      error instanceof Error
        ? `Failed to parse locate result: ${error.message}`
        : 'unknown error in locate';
    return {
      parseResult: {
        element: undefined,
        errors: errors.length > 0 ? [...errors, `(${msg})`] : [msg],
      },
      ...baseLocateResult,
    };
  }
}

export async function genericLocate(
  locateRequest: LocateRequest,
): Promise<LocateModelResponse> {
  const { options, targetElementDescription } = locateRequest;
  const modelRuntime = options.modelRuntime;
  const { adapter } = modelRuntime;
  assert(
    adapter.locate.kind === 'standard',
    'generic locate requires a standard locate adapter',
  );
  const { protocol, resultCodec } = adapter.locate.element;

  const systemPrompt = buildElementLocateSystemPrompt({
    systemPromptIntroduction: protocol.systemPromptIntroduction,
    responseInstructions: protocol.buildResponseInstructions(
      resultCodec.promptSpec,
    ),
  });

  const userInstructionPrompt = protocol.buildUserPrompt(
    userPromptToString(targetElementDescription),
  );

  const { messages, preparedImage } = await prepareLocateModelInput({
    systemPrompt,
    userPrompt: userInstructionPrompt,
    locateImage: locateRequest.locateImage,
    imagePreprocess: adapter.imagePreprocess,
    targetDescription: targetElementDescription,
    promptOrder: adapter.locate.promptOrder,
  });

  try {
    return await callAiAndParseWithRetry({
      callAi: (retryAttempt, previousParseError) =>
        callGenerativeAI(
          withSemanticRetryFeedback(messages, previousParseError),
          modelRuntime,
          {
            abortSignal: options.abortSignal,
            expectedJsonObjectResponse: protocol.expectedJsonObjectResponse,
            semanticRetryAttempt: retryAttempt,
          },
        ),
      parseResponse: (response): LocateModelResponse => {
        const parsedLocateResult = protocol.parseRawResponse(
          response.content,
          resultCodec.promptSpec,
        );
        const rawResponse = response.content;
        const locateError = parsedLocateResult.error;
        if (parsedLocateResult.kind === 'not-found') {
          return {
            rawResponse,
            rawAssistantOutput: response.rawAssistantOutput,
            usage: response.usage,
            reasoningContent: response.reasoning_content,
            errors: locateError ? [locateError] : [],
            outcome: 'not-found',
          };
        }

        try {
          const result = resultCodec.toPixelResult(parsedLocateResult.target, {
            preparedSize: preparedImage.preparedSize,
            contentSize: preparedImage.contentSize,
          });
          return {
            locatedPixelResult: result,
            rawResponse,
            rawAssistantOutput: response.rawAssistantOutput,
            usage: response.usage,
            reasoningContent: response.reasoning_content,
            errors: [],
          };
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          const message = [
            locateError && `error in locate result: ${locateError}`,
            `coordinate parsing error: ${errorMessage}`,
            formatLocateModelContext(modelRuntime),
          ]
            .filter(Boolean)
            .join('\n');
          throw new Error(message, { cause: error });
        }
      },
      toParseError: (error, response) => {
        const parseErrorMessage =
          error instanceof Error
            ? `Failed to parse locate result: ${error.message}`
            : 'unknown error in locate result';
        return new AIResponseParseError(
          parseErrorMessage,
          response.content,
          response.usage,
          response.rawAssistantOutput,
          response.reasoning_content,
        );
      },
      parseRetryTimes: modelRuntime.config.retryCount,
      parseRetryInterval: modelRuntime.config.retryInterval,
      abortSignal: options.abortSignal,
      onParseRetry: (error) => {
        debugGrounding(
          'retrying locate after coordinate parsing failed: %s',
          error instanceof Error ? error.message : String(error),
        );
      },
    });
  } catch (callError) {
    if (callError instanceof AIResponseParseError) {
      return {
        rawResponse: callError.rawResponse,
        rawAssistantOutput: callError.rawAssistantOutput,
        usage: callError.usage,
        reasoningContent: callError.reasoningContent,
        errors: [callError.message],
      };
    }

    const errorMessage =
      callError instanceof Error ? callError.message : String(callError);
    return {
      rawResponse: errorMessage,
      errors: [`AI call error: ${errorMessage}`],
    };
  }
}
