import type {
  ConversationSystemMessage,
  ConversationUserMessage,
} from '@/ai-model/service-caller/types';
import type {
  AIDataExtractionResponse,
  AIUsageInfo,
  RawAssistantOutput,
  UIContext,
} from '@/types';
import { getDebug } from '@midscene/shared/logger';
import { renderUserContext } from '../../../agent/prompt-context';
import type { ModelRuntime } from '../../models';
import {
  buildInsightSystemPrompt,
  buildTypeQueryDemandValue,
  extractDataQueryPrompt,
} from '../../prompt/insight';
import {
  AIResponseParseError,
  callGenerativeAI,
} from '../../service-caller/index';
import {
  callAiAndParseWithRetry,
  withSemanticRetryFeedback,
} from '../../service-caller/semantic-retry';
import { multimodalPromptToMessages } from '../../shared/multimodal-prompt';
import { parseInsightResponse } from './insight-response-parser';
import {
  type InsightOptions,
  type InsightTaskType,
  type QueryInput,
  insightResultKey,
} from './query-input';

type InsightAIArgs = [ConversationSystemMessage, ...ConversationUserMessage[]];

const debugInsight = getDebug('ai:insight');

export interface ExtractOptions {
  /** Explicit task type; never infer from query keys. */
  type: InsightTaskType;
  checkNumberLoading?: boolean;
  input: QueryInput;
  uiContext: UIContext;
  pageDescription?: string;
  extractOption?: InsightOptions;
  modelRuntime: ModelRuntime;
  abortSignal?: AbortSignal;
}

export async function AiExtractElementInfo<T>(
  options: ExtractOptions,
): Promise<{
  parseResult: AIDataExtractionResponse<T>;
  rawResponse: string;
  usage?: AIUsageInfo;
  rawAssistantOutput?: RawAssistantOutput;
  reasoning_content?: string;
}> {
  const { type, input, uiContext, extractOption, modelRuntime } = options;
  const demand =
    type === 'Number' && options.checkNumberLoading
      ? {
          Number: `${buildTypeQueryDemandValue('Number', input.demand)}. Use the visible evidence to answer the question, including counting or calculating when requested. Return null if the evidence needed to answer is missing; do not guess or substitute an unrelated number.`,
          valueIsLoading:
            'Boolean. True only when the evidence needed to answer is missing and the UI shows that this content is loading. A finished empty list, missing content alone, or unrelated background activity does not qualify.',
        }
      : type === 'Query'
        ? input.demand
        : {
            [insightResultKey(type)]: buildTypeQueryDemandValue(
              type,
              input.demand,
            ),
          };

  const { booleanFn, protocol: insightProtocol } = modelRuntime.adapter.insight;
  if (
    (type === 'Boolean' || type === 'Assert' || type === 'WaitFor') &&
    booleanFn
  ) {
    const { value, rawResponse, usage } = await booleanFn({
      ...options,
      input: { ...input, demand },
    });
    return {
      parseResult: { data: { [insightResultKey(type)]: value } as T },
      rawResponse,
      usage,
    };
  }

  const systemPrompt = buildInsightSystemPrompt({
    screenshotIncluded: extractOption?.screenshotIncluded !== false,
    referenceImagesIncluded: !!input.images?.length,
    insightProtocol,
  });
  const screenshotBase64 = uiContext.screenshot.base64;

  const renderedUserContext = renderUserContext(extractOption?.userContext);
  const extractDataPromptText = extractDataQueryPrompt(
    options.pageDescription || '',
    demand,
    renderedUserContext,
  );

  const userContent: ConversationUserMessage['content'] = [];

  if (extractOption?.screenshotIncluded !== false) {
    const screenshotSequence = uiContext.screenshotSequence;
    if (screenshotSequence && screenshotSequence.length > 1) {
      userContent.push({
        type: 'text',
        text: `The following ${screenshotSequence.length} images are consecutive screenshots captured over a time window, ordered from earliest to latest (Frame 1 is first, Frame ${screenshotSequence.length} is last). They record what appeared on screen during that window. Some UI elements such as toasts, banners, or transitions may appear only in certain frames and be gone by later ones. Interpret the temporal scope from the statement or question itself: if it asks whether something appeared at any point, inspect the whole sequence; if it asks about the final or current state, use the relevant later frame; if it asks about a change or sequence, compare frames in order. Unless <DATA_DEMAND> explicitly asks for comparison or matching against reference images, base your answer on these screenshots and their contents.`,
      });

      screenshotSequence.forEach((frame, index) => {
        userContent.push({
          type: 'text',
          text: `Frame ${index + 1}/${screenshotSequence.length}`,
        });
        userContent.push({
          type: 'image',
          url: frame.base64,
        });
      });
    } else {
      userContent.push({
        type: 'text',
        text: 'This is the current screenshot to evaluate. Unless <DATA_DEMAND> explicitly asks for comparison or matching against reference images, base your answer on this screenshot and its contents when provided.',
      });

      userContent.push({
        type: 'image',
        url: screenshotBase64,
      });
    }
  }

  userContent.push({
    type: 'text',
    text: extractDataPromptText,
  });

  const msgs: InsightAIArgs = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: userContent,
    },
  ];

  if (input.images?.length) {
    const addOns = await multimodalPromptToMessages(input);
    msgs.push(...addOns);
  }

  return callAiAndParseWithRetry({
    callAi: (retryAttempt, previousParseError) =>
      callGenerativeAI(
        withSemanticRetryFeedback(msgs, previousParseError),
        modelRuntime,
        {
          abortSignal: options.abortSignal,
          semanticRetryAttempt: retryAttempt,
        },
      ),
    parseResponse: (response) => {
      const {
        content: rawResponse,
        usage,
        reasoning_content,
        rawAssistantOutput,
      } = response;
      const parseResult = parseInsightResponse<T>(
        rawResponse,
        insightProtocol.dataOutput,
        modelRuntime.adapter.jsonParser,
      );
      return {
        parseResult,
        rawResponse,
        rawAssistantOutput,
        usage,
        reasoning_content,
      };
    },
    toParseError: (parseError, response) => {
      const errorMessage =
        parseError instanceof Error ? parseError.message : String(parseError);
      return new AIResponseParseError(
        `XML parse error: ${errorMessage}`,
        response.content,
        response.usage,
        response.rawAssistantOutput,
      );
    },
    parseRetryTimes: modelRuntime.config.retryCount,
    parseRetryInterval: modelRuntime.config.retryInterval,
    abortSignal: options.abortSignal,
    onParseRetry: (error) => {
      debugInsight(
        'retrying insight after XML parsing failed: %s',
        error instanceof Error ? error.message : String(error),
      );
    },
  });
}
