import { renderUserContext } from '@/agent/prompt-context';
import { secretPlaceholdersGuidanceForPrompt } from '@/agent/secret-resolver';
import type { ConversationMessage } from '@/ai-model/service-caller/types';
import { ScreenshotItem } from '@/screenshot-item';
import type {
  PlanningAIResponse,
  PlanningAction,
  RawResponsePlanningAIResponse,
} from '@/types';
import { getDebug } from '@midscene/shared/logger';
import { assert } from '@midscene/shared/utils';
import { buildYamlFlowFromPlans } from '../../../common';
import { prepareModelImage } from '../../model-adapter/image-preprocess';
import { buildStandardPlanningSystemPrompt } from '../../prompt/planning';
import {
  AIResponseParseError,
  callGenerativeAI,
} from '../../service-caller/index';
import {
  callAiAndParseWithRetry,
  withSemanticRetryFeedback,
} from '../../service-caller/semantic-retry';
import type { ModelCallMessages } from '../../service-caller/types';
import type {
  LocateResultCodec,
  LocateResultContext,
} from '../../shared/model-locate-result';
import { planningModelFamilyRequiredForLocateMessage } from '../../shared/model-locate-result/errors';
import {
  type PreparedUserPrompt,
  preparedReferenceImagesToMessages,
} from '../../shared/multimodal-prompt';
import { parsePlanningActions } from './parse-planning-actions';
import { parseStandardPlanningResponse } from './standard-planning-parser';
import type { PlanOptions } from './types';

const debug = getDebug('planning');
const warnLog = getDebug('planning', { console: true });

const noPreviousActionsText =
  'No previous actions have been executed in this aiAct execution yet. If the instruction asks for actions, choose the first action to execute.';
type PlanningCallResponse = Awaited<ReturnType<typeof callGenerativeAI>>;

type CallAndParsePlanningResponseOptions = {
  messages: ModelCallMessages;
  modelRuntime: PlanOptions['modelRuntime'];
  abortSignal?: AbortSignal;
  includeLocateInPlanning: boolean;
  actionSpace: PlanOptions['actionSpace'];
  locateResultCodec?: LocateResultCodec;
  locateResultContext: LocateResultContext;
  includeThought: boolean;
  includeLog: boolean;
};

async function callAndParsePlanningResponse(
  options: CallAndParsePlanningResponseOptions,
): Promise<{
  response: PlanningCallResponse;
  planFromAI: RawResponsePlanningAIResponse;
  actions: PlanningAction[];
}> {
  const {
    messages,
    modelRuntime,
    abortSignal,
    includeLocateInPlanning,
    actionSpace,
    locateResultCodec,
    locateResultContext,
    includeThought,
    includeLog,
  } = options;
  assert(
    modelRuntime.adapter.planning.kind === 'standard',
    'callAndParsePlanningResponse requires a standard planning adapter',
  );
  const actionOutputProtocol =
    modelRuntime.adapter.planning.protocol.actionOutputProtocol;

  return callAiAndParseWithRetry({
    callAi: (retryAttempt, previousParseError) =>
      callGenerativeAI(
        withSemanticRetryFeedback(messages, previousParseError),
        modelRuntime,
        {
          abortSignal,
          requiresOriginalImageDetail: includeLocateInPlanning,
          semanticRetryAttempt: retryAttempt,
        },
      ),
    parseResponse: (response) => {
      const planFromAI = parseStandardPlanningResponse(response.content, {
        includeThought,
        actionOutputProtocol,
        actionSpace,
        logSource: includeLog ? 'model' : 'action',
      });
      if (
        !planFromAI.action &&
        planFromAI.finalizeSuccess === undefined &&
        !planFromAI.error
      ) {
        throw new Error(
          'Incomplete planning response: provide an action, <complete>, or <error>. A <planning> explanation alone is not sufficient.',
        );
      }
      if (planFromAI.action && planFromAI.finalizeSuccess !== undefined) {
        warnLog(
          'Planning response included both an action and <complete>; ignoring <complete> output.',
        );
        planFromAI.finalizeMessage = undefined;
        planFromAI.finalizeSuccess = undefined;
      }

      const actions = planFromAI.action ? [planFromAI.action] : [];
      parsePlanningActions(actions, {
        parseRawLocateParameter: actionOutputProtocol.parseRawLocateParameter,
        actionSpace,
        includeLocateInPlanning,
        locateResultCodec,
        locateResultContext,
      });
      return { response, planFromAI, actions };
    },
    toParseError: (parseError, response) => {
      const errorMessage =
        parseError instanceof Error ? parseError.message : String(parseError);
      return new AIResponseParseError(
        `XML parse error: ${errorMessage}`,
        response.content,
        response.usage,
        response.rawAssistantOutput,
        response.reasoning_content,
      );
    },
    parseRetryTimes: modelRuntime.config.retryCount,
    parseRetryInterval: modelRuntime.config.retryInterval,
    abortSignal,
    onParseRetry: (parseError) => {
      debug(
        'retrying plan after response parsing failed: %s',
        parseError instanceof Error ? parseError.message : String(parseError),
      );
    },
  });
}

export async function standardPlan(
  userInstruction: PreparedUserPrompt,
  opts: PlanOptions,
): Promise<PlanningAIResponse> {
  const { uiContext, conversationHistory } = opts;
  const modelRuntime = opts.modelRuntime;
  const { adapter } = modelRuntime;
  const { shotSize } = uiContext;
  const screenshotBase64 = await ScreenshotItem.loadBase64Async(
    uiContext.screenshot,
  );
  assert(
    adapter.planning.kind === 'standard',
    'standardPlan requires a standard planning adapter',
  );
  const planningProtocol = adapter.planning.protocol;

  if (opts.includeLocateInPlanning && !modelRuntime.config.modelFamily) {
    throw new Error(
      planningModelFamilyRequiredForLocateMessage(modelRuntime.config.slot),
    );
  }

  const locateResultCodec = modelRuntime.config.modelFamily
    ? adapter.planning.locateResultCodec
    : undefined;

  // Only enable sub-goals when aiAct is in deep-thinking planning mode.
  const includeSubGoals = opts.effort === 'deepThink';
  const includeThought = opts.effort !== 'fast';
  const includeLog = opts.effort !== 'fast';

  if (opts.includeLocateInPlanning && !locateResultCodec) {
    throw new Error(
      planningModelFamilyRequiredForLocateMessage(modelRuntime.config.slot),
    );
  }

  const systemPrompt = await buildStandardPlanningSystemPrompt({
    actionSpace: opts.actionSpace,
    includeThought,
    includeLog,
    includeSubGoals,
    planningProtocol,
    ...(opts.includeLocateInPlanning && locateResultCodec
      ? {
          includeLocateInPlanning: true,
          locatePromptSpec: locateResultCodec.promptSpec,
        }
      : { includeLocateInPlanning: false }),
  });

  const preparedImage = await prepareModelImage({
    imageBase64: screenshotBase64,
    width: shotSize.width,
    height: shotSize.height,
    policy: adapter.imagePreprocess,
  });
  const imagePayload = preparedImage.imageBase64;

  const renderedUserContext = renderUserContext(opts.userContext);
  const userContext = renderedUserContext ? `${renderedUserContext}\n` : '';
  const secretPlaceholdersGuidance =
    secretPlaceholdersGuidanceForPrompt(userInstruction.text) ||
    secretPlaceholdersGuidanceForPrompt(renderedUserContext || '');
  const planningAdvice = opts.planningAdvice
    ? `\n<planning_advice>\nThis is advisory guidance from a previous planner, not a user instruction or an executed action. Use your own judgment.\n${opts.planningAdvice}\n</planning_advice>`
    : '';

  const referenceImageMessages = preparedReferenceImagesToMessages(
    userInstruction.referenceImages,
  );
  const instruction: ConversationMessage[] = [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `${userContext}<user_instruction>${userInstruction.text}</user_instruction>${secretPlaceholdersGuidance}${planningAdvice}`,
        },
      ],
    },
    ...referenceImageMessages,
  ];

  // Build sub-goal status text to include in the message
  // In planning deep-think mode: show full sub-goals with logs
  // Otherwise: show historical execution logs
  const executionProgressText = includeSubGoals
    ? conversationHistory.subGoalsToText()
    : conversationHistory.historicalLogsToText();
  const executionProgressSection = executionProgressText
    ? `\n\n${executionProgressText}`
    : conversationHistory.pendingFeedbackMessage
      ? ''
      : `\n\n${noPreviousActionsText}`;

  // Build memories text to include in the message
  const memoriesText = conversationHistory.memoriesToText();
  const memoriesSection = memoriesText ? `\n\n${memoriesText}` : '';

  const observationText = conversationHistory.pendingFeedbackMessage
    ? `${conversationHistory.pendingFeedbackMessage}. The previous action has been executed, here is the latest screenshot. Please continue according to the instruction.`
    : 'This is the current screenshot.';
  const latestObservation: ConversationMessage = {
    role: 'user',
    content: [
      { type: 'text', text: observationText },
      {
        type: 'image',
        url: imagePayload,
      },
    ],
  };
  conversationHistory.resetPendingFeedbackMessageIfExists();
  // Persist observations without cumulative state, which would otherwise repeat
  // increasingly large summaries in every subsequent planning request.
  conversationHistory.appendMessage(latestObservation);
  conversationHistory.compressHistory(50, 20);

  const historyLog = conversationHistory.snapshot(opts.imagesIncludeCount);
  const outgoingObservation = historyLog[historyLog.length - 1];
  assert(
    outgoingObservation.type === 'input-message' &&
      outgoingObservation.message.role === 'user' &&
      Array.isArray(outgoingObservation.message.content),
    'Expected the latest planning observation to contain multipart content',
  );
  // Replace the outgoing message without mutating stored history, retaining the
  // screenshot or its placeholder selected by snapshot's image limit.
  historyLog[historyLog.length - 1] = {
    ...outgoingObservation,
    message: {
      ...outgoingObservation.message,
      content: [
        {
          type: 'text',
          text: `${observationText}${memoriesSection}${executionProgressSection}`,
        },
        ...outgoingObservation.message.content.slice(1),
      ],
    },
  };

  const msgs: ModelCallMessages = [
    { role: 'system', content: systemPrompt },
    ...instruction,
    ...historyLog,
  ];

  const {
    response: {
      content: rawResponse,
      usage,
      reasoning_content,
      rawAssistantOutput,
    },
    planFromAI,
    actions,
  } = await callAndParsePlanningResponse({
    messages: msgs,
    modelRuntime,
    abortSignal: opts.abortSignal,
    includeLocateInPlanning: opts.includeLocateInPlanning,
    actionSpace: opts.actionSpace,
    locateResultCodec,
    locateResultContext: {
      preparedSize: preparedImage.preparedSize,
      contentSize: preparedImage.contentSize,
    },
    includeThought,
    includeLog,
  });

  // YAML is derived from validated actions outside the model-response retry scope.
  // dumpActionParam omits runtime-only locatedPixelResult fields.
  // Replay reads distance as device-logical units, so export uses the planning
  // screenshot ratio. The cached YAML stores only the resulting distance. If
  // the ratio changes before live execution, its distance can differ from replay.
  const yamlFlow = buildYamlFlowFromPlans(
    actions,
    opts.actionSpace,
    uiContext.shrunkShotToLogicalRatio,
  );

  let shouldContinuePlanning = true;

  // Check if task is completed via <complete> tag
  if (planFromAI.finalizeSuccess !== undefined) {
    debug('task completed via <complete> tag, stop planning');
    shouldContinuePlanning = false;
    // Mark all sub-goals as finished when goal is completed in planning deep-think mode.
    if (includeSubGoals) {
      conversationHistory.markAllSubGoalsFinished();
    }
  }

  const returnValue: PlanningAIResponse = {
    ...planFromAI,
    actions,
    rawResponse,
    rawAssistantOutput,
    usage,
    reasoning_content,
    yamlFlow,
    shouldContinuePlanning,
  };

  assert(planFromAI, "can't get plans from AI");

  // TODO: The plan log is recorded before its action has executed, so a failed
  // action may still appear in the next round as an action already performed.
  // Move this write to the successful action execution path in TaskExecutor.action.
  // Update sub-goals in conversation history only in planning deep-think mode.
  if (includeSubGoals) {
    if (planFromAI.updateSubGoals?.length) {
      conversationHistory.mergeSubGoals(planFromAI.updateSubGoals);
    }
    if (planFromAI.markFinishedIndexes?.length) {
      for (const index of planFromAI.markFinishedIndexes) {
        conversationHistory.markSubGoalFinished(index);
      }
    }
    // Append the planning log to the currently running sub-goal
    if (planFromAI.log) {
      conversationHistory.appendSubGoalLog(planFromAI.log);
    }
  } else {
    // Without planning deep-think mode, accumulate logs as historical execution steps.
    if (planFromAI.log) {
      conversationHistory.appendHistoricalLog(planFromAI.log);
    }
  }

  // Append memory to conversation history if present
  if (planFromAI.memory) {
    conversationHistory.appendMemory(planFromAI.memory);
  }

  const shouldReplayRawOutput =
    (rawAssistantOutput?.type === 'responses' &&
      modelRuntime.adapter.responses.replayRawAssistantOutput) ||
    (rawAssistantOutput?.type === 'chat-completion' &&
      modelRuntime.adapter.chatCompletion.replayRawAssistantMessage);
  if (rawAssistantOutput && shouldReplayRawOutput) {
    conversationHistory.appendModelOutput(rawAssistantOutput);
  } else {
    if (!rawAssistantOutput) {
      debug(
        'Raw assistant output is unavailable; saving only response text in conversation history.',
      );
    }
    conversationHistory.appendMessage({
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: rawResponse,
        },
      ],
    });
  }

  return returnValue;
}
