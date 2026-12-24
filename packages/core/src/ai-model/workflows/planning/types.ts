import type {
  AiActEffort,
  DeviceAction,
  PlanningAIResponse,
  UIContext,
} from '@/types';
import type { ModelRuntime } from '../../models';
import type { PreparedUserPrompt } from '../../shared/multimodal-prompt';
import type { ConversationHistory } from './conversation-history';

export interface PlanOptions {
  uiContext: UIContext;
  actionSpace: DeviceAction<any>[];
  /** Raw supplemental user context; rendered when assembling model messages. */
  userContext?: string;
  /** Advisory guidance from a previous planner, not a user instruction. */
  planningAdvice?: string;
  /** Fresh executor facts for the current planning cycle; not inferred plan history. */
  executionFeedback?: string;
  modelRuntime: ModelRuntime;
  getDefaultModelRuntime?: () => ModelRuntime;
  conversationHistory: ConversationHistory;
  includeLocateInPlanning: boolean;
  imagesIncludeCount?: number;
  // Controls aiAct planning prompt shape and state updates, such as sub-goals.
  effort: AiActEffort;
  abortSignal?: AbortSignal;
}

export type PlanFn = (
  userInstruction: PreparedUserPrompt,
  options: PlanOptions,
) => Promise<PlanningAIResponse>;
