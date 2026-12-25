import { buildLocatePromptWithUserContext } from '@/agent/prompt-context';
import { ScreenshotItem } from '@/screenshot-item';
import type { RawAssistantOutput } from '@/types';
import type { AIUsageInfo, Rect, UIContext } from '@/types';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import type { TUserPrompt } from '../../../common';
import { userPromptToString } from '../../../common';
import type { ModelRuntime } from '../../models';
import { buildSearchAreaLocateSystemPrompt } from '../../prompt/locate';
import {
  AIResponseParseError,
  callGenerativeAI,
} from '../../service-caller/index';
import {
  callAiAndParseWithRetry,
  withSemanticRetryFeedback,
} from '../../service-caller/semantic-retry';
import {
  buildSearchAreaConfig,
  expandSearchArea,
  mergeSearchAreaResults,
} from './search-area';
import type { SearchAreaConfig } from './types';
import { formatLocateModelContext, prepareLocateModelInput } from './utils';

const debugSection = getDebug('ai:grounding:section');

type SectionLocateRawResponse = Awaited<ReturnType<typeof callGenerativeAI>>;

export async function AiLocateSection(options: {
  uiContext: UIContext;
  sectionDescription: TUserPrompt;
  userContext?: string;
  modelRuntime: ModelRuntime;
  abortSignal?: AbortSignal;
}): Promise<{
  searchAreaConfig?: SearchAreaConfig;
  error?: string;
  rawResponse: string;
  rawAssistantOutput?: RawAssistantOutput;
  usage?: AIUsageInfo;
}> {
  const { uiContext } = options;
  const sectionDescription = buildLocatePromptWithUserContext(
    options.sectionDescription,
    options.userContext,
  );
  const modelRuntime = options.modelRuntime;
  const { adapter } = modelRuntime;
  assert(
    adapter.locate.kind === 'standard',
    'section locate requires a standard locate adapter',
  );
  const searchArea = adapter.locate.searchArea;
  assert(searchArea, 'section locate requires a search area operation');
  const { protocol: searchAreaProtocol, resultCodec } = searchArea;
  const screenshotBase64 = await ScreenshotItem.loadBase64Async(
    uiContext.screenshot,
  );

  const systemPrompt = buildSearchAreaLocateSystemPrompt({
    systemPromptIntroduction: searchAreaProtocol.systemPromptIntroduction,
    responseInstructions: searchAreaProtocol.buildResponseInstructions(
      resultCodec.promptSpec,
    ),
  });

  const userInstructionPrompt = searchAreaProtocol.buildUserPrompt(
    userPromptToString(sectionDescription),
  );

  const { messages, preparedImage } = await prepareLocateModelInput({
    systemPrompt,
    userPrompt: userInstructionPrompt,
    locateImage: {
      imageBase64: screenshotBase64,
      width: uiContext.shotSize.width,
      height: uiContext.shotSize.height,
    },
    imagePreprocess: adapter.imagePreprocess,
    targetDescription: sectionDescription,
    promptOrder: adapter.locate.promptOrder,
  });

  let parsedResult:
    | {
        result: SectionLocateRawResponse;
        sectionError?: string;
        mergedRect?: undefined;
      }
    | {
        result: SectionLocateRawResponse;
        sectionError?: string;
        mergedRect: Rect;
      };

  try {
    parsedResult = await callAiAndParseWithRetry({
      callAi: (retryAttempt, previousParseError) =>
        callGenerativeAI(
          withSemanticRetryFeedback(messages, previousParseError),
          modelRuntime,
          {
            abortSignal: options.abortSignal,
            expectedJsonObjectResponse:
              searchAreaProtocol.expectedJsonObjectResponse,
            semanticRetryAttempt: retryAttempt,
          },
        ),
      parseResponse: (response) => {
        const parsedLocateResult = searchAreaProtocol.parseRawResponse(
          response.content,
          resultCodec.promptSpec,
        );
        const sectionError = parsedLocateResult.error;
        if (parsedLocateResult.kind === 'not-found') {
          return { result: response, sectionError };
        }

        try {
          const locateResultContext = {
            preparedSize: preparedImage.preparedSize,
            contentSize: preparedImage.contentSize,
          };
          const target = resultCodec.toPixelResult(
            parsedLocateResult.target,
            locateResultContext,
          );
          const references = parsedLocateResult.references?.map((reference) =>
            resultCodec.toPixelResult(reference, locateResultContext),
          );
          const mergedRect = mergeSearchAreaResults(target, references);
          debugSection('mergedRect %j', mergedRect);
          return {
            result: response,
            sectionError,
            mergedRect,
          };
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          const message = [
            sectionError && `error in section locate result: ${sectionError}`,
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
            ? `Failed to parse section locate result: ${error.message}`
            : 'unknown error in section locate';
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
        debugSection(
          'retrying section locate after coordinate parsing failed: %s',
          error instanceof Error ? error.message : String(error),
        );
      },
    });
  } catch (callError) {
    if (callError instanceof AIResponseParseError) {
      return {
        searchAreaConfig: undefined,
        error: callError.message,
        rawResponse: callError.rawResponse,
        rawAssistantOutput: callError.rawAssistantOutput,
        usage: callError.usage,
      };
    }

    const errorMessage =
      callError instanceof Error ? callError.message : String(callError);
    return {
      searchAreaConfig: undefined,
      error: `AI call error: ${errorMessage}`,
      rawResponse: errorMessage,
    };
  }

  const { result, sectionError, mergedRect } = parsedResult;
  if (!mergedRect) {
    return {
      searchAreaConfig: undefined,
      error: sectionError,
      rawResponse: result.content,
      rawAssistantOutput: result.rawAssistantOutput,
      usage: result.usage,
    };
  }

  try {
    const expandedRect = expandSearchArea(mergedRect, uiContext.shotSize);
    const originalWidth = expandedRect.width;
    const originalHeight = expandedRect.height;
    debugSection('expanded sectionRect %j', expandedRect);

    const searchAreaConfig = await buildSearchAreaConfig({
      uiContext,
      baseRect: mergedRect,
    });

    debugSection(
      'scaled section image from %dx%d to %dx%d (scale=%d)',
      originalWidth,
      originalHeight,
      searchAreaConfig.image.width,
      searchAreaConfig.image.height,
      searchAreaConfig.mapping.scale,
    );
    return {
      searchAreaConfig,
      error: sectionError,
      rawResponse: result.content,
      rawAssistantOutput: result.rawAssistantOutput,
      usage: result.usage,
    };
  } catch (error) {
    const parseErrorMessage =
      error instanceof Error
        ? `Failed to parse section locate result: ${error.message}`
        : 'unknown error in section locate';
    const errorMessage = sectionError
      ? `${sectionError} (${parseErrorMessage})`
      : parseErrorMessage;
    return {
      searchAreaConfig: undefined,
      error: errorMessage,
      rawResponse: result.content,
      rawAssistantOutput: result.rawAssistantOutput,
      usage: result.usage,
    };
  }
}
