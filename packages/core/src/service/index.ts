import type { ModelRuntime } from '@/ai-model/models';
import { elementDescriberInstruction } from '@/ai-model/prompt/describe';
import {
  AIResponseParseError,
  callAIWithObjectResponse,
} from '@/ai-model/service-caller';
import type { ModelCallMessages } from '@/ai-model/service-caller/types';
import type { MessageContent } from '@/ai-model/service-caller/types';
import { modelFamilyRequiredForLocateMessage } from '@/ai-model/shared/model-locate-result/errors';
import {
  AiLocateElement,
  AiLocateSection,
  buildSearchAreaConfig,
} from '@/ai-model/workflows/grounding';
import { mergeSearchAreaResults } from '@/ai-model/workflows/grounding/search-area';
import type { SearchAreaConfig } from '@/ai-model/workflows/grounding/types';
import { AiExtractElementInfo } from '@/ai-model/workflows/insight';
import type {
  InsightOptions,
  InsightTaskType,
  QueryInput,
} from '@/ai-model/workflows/insight/query-input';
import type { RawAssistantOutput } from '@/types';
import type {
  AIDescribeElementResponse,
  AIUsageInfo,
  DetailedLocateParam,
  LocateResultElement,
  LocateResultWithDump,
  PartialServiceDumpFromSDK,
  Rect,
  ServiceExtractResult,
  ServiceTaskInfo,
  UIContext,
} from '@/types';
import { ServiceError } from '@/types';
import {
  compositeElementInfoImg,
  compositePointMarkerImg,
  cropByRect,
  resizeBase64ImageToJpeg,
} from '@midscene/shared/img';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import { userPromptToString } from '../common';
import {
  createServiceDump,
  getDescribeDeepContextAreas,
  getDescribeDeepLocateResizeSize,
  getDescribeMarkerBorderThickness,
  getDescribeMarkerRect,
  getRectInCrop,
  recoverDescribeResponseFromParseError,
} from './utils';

export interface LocateOpts {
  uiContext?: UIContext;
  planLocatedElement?: LocateResultElement;
}

export type AnyValue<T> = {
  [K in keyof T]: unknown extends T[K] ? any : T[K];
};

interface ServiceOptions {
  taskInfo?: Omit<ServiceTaskInfo, 'durationMs'>;
}

interface LocateSearchAreaResult {
  config?: SearchAreaConfig;
  error?: string;
  trace: {
    sourceRect?: Rect;
    rawResponse?: string;
    rawAssistantOutput?: RawAssistantOutput;
    usage?: AIUsageInfo;
  };
}

const debug = getDebug('ai:service');

export default class Service {
  contextRetrieverFn: (signal?: AbortSignal) => Promise<UIContext> | UIContext;

  taskInfo?: Omit<ServiceTaskInfo, 'durationMs'>;

  constructor(
    uiContext:
      | UIContext
      | ((signal?: AbortSignal) => Promise<UIContext> | UIContext),
    opt?: ServiceOptions,
  ) {
    assert(uiContext, 'uiContext is required for Service');
    if (typeof uiContext === 'function') {
      this.contextRetrieverFn = uiContext;
    } else {
      this.contextRetrieverFn = () => Promise.resolve(uiContext);
    }

    if (typeof opt?.taskInfo !== 'undefined') {
      this.taskInfo = opt.taskInfo;
    }
  }

  async locate(
    query: DetailedLocateParam,
    opt: LocateOpts,
    modelRuntime: ModelRuntime,
    abortSignal?: AbortSignal,
  ): Promise<LocateResultWithDump> {
    const { config: modelConfig } = modelRuntime;
    const { prompt, userContext } = query;
    assert(prompt, 'query is required for locate');

    if (!modelConfig.modelFamily) {
      throw new Error(modelFamilyRequiredForLocateMessage(modelConfig.slot));
    }

    const uiContext = opt?.uiContext || (await this.contextRetrieverFn());

    const searchAreaStartTime = Date.now();
    const searchArea = await this.resolveLocateSearchArea({
      query,
      opt,
      uiContext,
      modelRuntime,
      abortSignal,
    });

    if (!searchArea.config && searchArea.error) {
      const errorMessage = `cannot find search area for "${userPromptToString(query.prompt)}": ${searchArea.error}`;
      const taskInfo: ServiceTaskInfo = {
        ...(this.taskInfo ? this.taskInfo : {}),
        durationMs: Date.now() - searchAreaStartTime,
        searchAreaRawResponse: searchArea.trace.rawResponse,
        searchAreaRawChoiceMessage: searchArea.trace.rawAssistantOutput,
        searchAreaUsage: searchArea.trace.usage,
      };
      const dump = createServiceDump({
        type: 'locate',
        userQuery: { element: prompt },
        matchedElement: [],
        data: null,
        taskInfo,
        deepLocate: true,
        error: errorMessage,
      });
      throw new ServiceError(errorMessage, dump);
    }

    const startTime = Date.now();
    const {
      parseResult,
      rawResponse,
      rawAssistantOutput,
      usage,
      reasoning_content,
    } = await AiLocateElement({
      uiContext,
      targetElementDescription: prompt,
      userContext,
      searchConfig: searchArea.config,
      modelRuntime,
      abortSignal,
    });

    const timeCost = Date.now() - startTime;
    const taskInfo: ServiceTaskInfo = {
      ...(this.taskInfo ? this.taskInfo : {}),
      durationMs: timeCost,
      rawResponse,
      rawAssistantOutput,
      formatResponse: parseResult,
      usage,
      searchArea: searchArea.trace.sourceRect,
      searchAreaRawResponse: searchArea.trace.rawResponse,
      searchAreaRawChoiceMessage: searchArea.trace.rawAssistantOutput,
      searchAreaUsage: searchArea.trace.usage,
      reasoning_content,
    };

    let errorLog: string | undefined;
    if (parseResult.errors?.length) {
      errorLog = `failed to locate element: \n${parseResult.errors.join('\n')}`;
    }

    const dumpData: PartialServiceDumpFromSDK = {
      type: 'locate',
      userQuery: {
        element: prompt,
      },
      data: null,
      taskInfo,
      deepLocate: !!searchArea.trace.sourceRect,
      error: errorLog,
    };

    const element = parseResult.element;

    const dump = createServiceDump({
      ...dumpData,
      matchedElement: element ? [element] : [],
    });

    if (errorLog) {
      throw new ServiceError(errorLog, dump);
    }

    if (element) {
      return {
        element: {
          center: element.center,
          description: element.description,
          ...(element.rect ? { rect: element.rect } : {}),
        },
        dump,
      };
    }

    return {
      element: null,
      dump,
    };
  }

  private async resolveLocateSearchArea(options: {
    query: DetailedLocateParam;
    opt: LocateOpts;
    uiContext: UIContext;
    modelRuntime: ModelRuntime;
    abortSignal?: AbortSignal;
  }): Promise<LocateSearchAreaResult> {
    const { query, opt, uiContext, modelRuntime, abortSignal } = options;
    const { adapter } = modelRuntime;
    const hasPlanLocatedElement = !!opt?.planLocatedElement?.center;

    if (!query.deepLocate) {
      return { trace: {} };
    }

    // TODO: Make the plan, section-locate, and element-locate fallback paths
    // resolve only the source rect, then build the search-area config once in
    // this orchestration layer instead of building it inside AiLocateSection.
    if (hasPlanLocatedElement) {
      const config = await buildSearchAreaConfig({
        uiContext,
        baseRect: mergeSearchAreaResults(opt.planLocatedElement!),
      });

      return {
        config,
        trace: {
          sourceRect: config.sourceRect,
          rawResponse: JSON.stringify({
            source: 'plan-located-element',
            center: opt.planLocatedElement!.center,
            rect: opt.planLocatedElement!.rect,
          }),
        },
      };
    }

    if (adapter.locate.kind === 'standard' && adapter.locate.searchArea) {
      const searchAreaResponse = await AiLocateSection({
        uiContext,
        sectionDescription: query.prompt,
        userContext: query.userContext,
        modelRuntime,
        abortSignal,
      });
      const { searchAreaConfig } = searchAreaResponse;
      if (!searchAreaConfig) {
        return {
          error: searchAreaResponse.error || 'unknown search area error',
          trace: {
            rawResponse: searchAreaResponse.rawResponse,
            rawAssistantOutput: searchAreaResponse.rawAssistantOutput,
            usage: searchAreaResponse.usage,
          },
        };
      }

      return {
        config: searchAreaConfig,
        trace: {
          sourceRect: searchAreaConfig.sourceRect,
          rawResponse: searchAreaResponse.rawResponse,
          rawAssistantOutput: searchAreaResponse.rawAssistantOutput,
          usage: searchAreaResponse.usage,
        },
      };
    }

    const firstPassLocateResult = await AiLocateElement({
      uiContext,
      targetElementDescription: query.prompt,
      userContext: query.userContext,
      modelRuntime,
      abortSignal,
    });
    assert(
      firstPassLocateResult.parseResult.element?.center,
      `cannot find search area for "${userPromptToString(query.prompt)}"${
        firstPassLocateResult.parseResult.errors?.length
          ? `: ${firstPassLocateResult.parseResult.errors.join('\n')}`
          : ''
      }`,
    );

    const config = await buildSearchAreaConfig({
      uiContext,
      baseRect: mergeSearchAreaResults(
        firstPassLocateResult.parseResult.element!,
      ),
    });

    return {
      config,
      trace: {
        sourceRect: config.sourceRect,
        rawResponse: JSON.stringify({
          source: 'deep-locate-first-pass',
          center: firstPassLocateResult.parseResult.element?.center,
          rect: firstPassLocateResult.parseResult.element?.rect,
          rawResponse: firstPassLocateResult.rawResponse,
        }),
        rawAssistantOutput: firstPassLocateResult.rawAssistantOutput,
        usage: firstPassLocateResult.usage,
      },
    };
  }

  async extract<T>(
    input: QueryInput,
    modelRuntime: ModelRuntime,
    type: InsightTaskType,
    opt?: InsightOptions,
    pageDescription?: string,
    uiContext?: UIContext,
    executionOptions?: {
      abortSignal?: AbortSignal;
      checkNumberLoading?: boolean;
    },
  ): Promise<ServiceExtractResult<T>> {
    const dataDemand = input.demand;
    assert(uiContext, 'uiContext is required for extract');
    assert(
      typeof dataDemand === 'object' || typeof dataDemand === 'string',
      `dataDemand should be object or string, but get ${typeof dataDemand}`,
    );

    const startTime = Date.now();

    let parseResult: Awaited<
      ReturnType<typeof AiExtractElementInfo<T>>
    >['parseResult'];
    let rawResponse: string;
    let rawAssistantOutput: RawAssistantOutput | undefined;
    let usage: Awaited<ReturnType<typeof AiExtractElementInfo<T>>>['usage'];
    let reasoning_content: string | undefined;

    try {
      const result = await AiExtractElementInfo<T>({
        uiContext,
        input,
        type,
        extractOption: opt,
        modelRuntime,
        pageDescription,
        abortSignal: executionOptions?.abortSignal,
        checkNumberLoading: executionOptions?.checkNumberLoading,
      });
      parseResult = result.parseResult;
      rawResponse = result.rawResponse;
      rawAssistantOutput = result.rawAssistantOutput;
      usage = result.usage;
      reasoning_content = result.reasoning_content;
    } catch (error) {
      if (error instanceof AIResponseParseError) {
        // Create dump with usage and rawResponse from the error
        const timeCost = Date.now() - startTime;
        const taskInfo: ServiceTaskInfo = {
          ...(this.taskInfo ? this.taskInfo : {}),
          durationMs: timeCost,
          rawResponse: error.rawResponse,
          rawAssistantOutput: error.rawAssistantOutput,
          usage: error.usage,
        };
        const dump = createServiceDump({
          type: 'extract',
          userQuery: { dataDemand },
          data: null,
          taskInfo,
          error: error.message,
        });
        throw new ServiceError(error.message, dump);
      }
      throw error;
    }

    const timeCost = Date.now() - startTime;
    const taskInfo: ServiceTaskInfo = {
      ...(this.taskInfo ? this.taskInfo : {}),
      durationMs: timeCost,
      rawResponse,
      rawAssistantOutput,
      formatResponse: parseResult,
      usage,
      reasoning_content,
    };

    let errorLog: string | undefined;
    if (parseResult.errors?.length) {
      errorLog = `AI response error: \n${parseResult.errors.join('\n')}`;
    }

    const dumpData: PartialServiceDumpFromSDK = {
      type: 'extract',
      userQuery: {
        dataDemand,
      },
      data: null,
      taskInfo,
      error: errorLog,
    };

    const { data, thought } = parseResult || {};

    const dump = createServiceDump({
      ...dumpData,
      data,
    });

    if (errorLog && !data) {
      throw new ServiceError(errorLog, dump);
    }

    return {
      data,
      thought,
      usage,
      reasoning_content,
      dump,
    };
  }

  async describe(
    target: Rect | [number, number],
    modelRuntime: ModelRuntime,
    opt?: {
      deepDescribe?: boolean;
      uiContext?: UIContext;
    },
  ): Promise<Pick<AIDescribeElementResponse, 'description'>> {
    assert(target, 'target is required for service.describe');
    const uiContext = opt?.uiContext || (await this.contextRetrieverFn());
    const { shotSize } = uiContext;
    const screenshotBase64 = uiContext.screenshot.base64;
    assert(screenshotBase64, 'screenshot is required for service.describe');
    const systemPrompt = elementDescriberInstruction();

    // Convert [x,y] center point to Rect if needed
    const defaultRectSize = 30;
    const targetFromPoint = Array.isArray(target);
    const targetRect: Rect = targetFromPoint
      ? {
          left: Math.floor(target[0] - defaultRectSize / 2),
          top: Math.floor(target[1] - defaultRectSize / 2),
          width: defaultRectSize,
          height: defaultRectSize,
        }
      : target;
    const targetPoint = targetFromPoint
      ? {
          x: target[0],
          y: target[1],
        }
      : undefined;

    const usePointMarker = targetFromPoint;
    const imagePayload = usePointMarker
      ? await compositePointMarkerImg({
          inputImgBase64: screenshotBase64,
          size: shotSize,
          point: targetPoint!,
        })
      : await compositeElementInfoImg({
          inputImgBase64: screenshotBase64,
          size: shotSize,
          elementsPositionInfo: [
            {
              rect: getDescribeMarkerRect(targetRect),
            },
          ],
          borderThickness: getDescribeMarkerBorderThickness(targetRect),
          centerPoint: true,
        });

    const shouldDeepDescribe = opt?.deepDescribe;
    let imageContent: MessageContent[];
    if (shouldDeepDescribe) {
      const contextAreas = getDescribeDeepContextAreas(targetRect, shotSize);
      const contextImages = await Promise.all(
        contextAreas.map(async (area) => {
          debug('describe: cropping deep context area', area);
          const croppedResult = await cropByRect(screenshotBase64, area.rect);
          const cropSize = {
            width: croppedResult.width,
            height: croppedResult.height,
          };
          const targetInCrop = getRectInCrop(targetRect, area.rect, cropSize);
          const markedCropPayload = targetFromPoint
            ? await compositePointMarkerImg({
                inputImgBase64: croppedResult.imageBase64,
                size: cropSize,
                point: {
                  x: targetPoint!.x - area.rect.left,
                  y: targetPoint!.y - area.rect.top,
                },
              })
            : await compositeElementInfoImg({
                inputImgBase64: croppedResult.imageBase64,
                size: cropSize,
                elementsPositionInfo: [
                  {
                    rect: getDescribeMarkerRect(targetInCrop),
                  },
                ],
                borderThickness: getDescribeMarkerBorderThickness(targetInCrop),
                centerPoint: true,
              });
          const resizeSize = getDescribeDeepLocateResizeSize(croppedResult);
          return {
            kind: area.kind,
            imageBase64: resizeSize
              ? await resizeBase64ImageToJpeg(markedCropPayload, {
                  sourceSize: cropSize,
                  targetSize: resizeSize,
                })
              : markedCropPayload,
          };
        }),
      );
      const contextImageContent = contextImages.flatMap<MessageContent>(
        (item, index) => [
          {
            type: 'text',
            text: `Image ${index + 2}: focused detail crop around the target, for reading text, icon shape, and exact local boundaries.`,
          },
          {
            type: 'image',
            url: item.imageBase64,
          },
        ],
      );

      imageContent = [
        {
          type: 'text' as const,
          text: 'Use these images together to describe the real UI target marked by the temporary target marker. Do not describe the marker itself.',
        },
        {
          type: 'text' as const,
          text: 'Image 1: full screenshot overview with the target marker, for page position and ownership context.',
        },
        {
          type: 'image' as const,
          url: imagePayload,
        },
        ...contextImageContent,
      ];
    } else {
      imageContent = [
        {
          type: 'text' as const,
          text: 'Full screenshot with a temporary target marker (a ring with a crosshair) marking the target:',
        },
        {
          type: 'image' as const,
          url: imagePayload,
        },
      ];
    }

    const msgs: ModelCallMessages = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: imageContent,
      },
    ];

    let res: Awaited<
      ReturnType<typeof callAIWithObjectResponse<AIDescribeElementResponse>>
    >;
    try {
      res = await callAIWithObjectResponse<AIDescribeElementResponse>(
        msgs,
        modelRuntime,
      );
    } catch (error) {
      const recoveredResponse = recoverDescribeResponseFromParseError(error);
      if (!recoveredResponse) {
        throw error;
      }
      debug('describe: recovered malformed description JSON response');
      return recoveredResponse;
    }

    const { content } = res;
    assert(!content.error, `describe failed: ${content.error}`);
    assert(content.description, 'failed to describe the element');
    return content;
  }
}
