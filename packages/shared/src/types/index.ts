import type { NodeType } from '../constants';
import type { ElementInfo } from '../extractor';

export interface Point {
  left: number;
  top: number;
}

export interface Size {
  width: number; // The image sent to AI model will be resized to this width, also the coordinates in the action space will be scaled to the range [0, width]. Usually you should set it to the logical pixel size
  height: number; // The image sent to AI model will be resized to this height, also the coordinates in the action space will be scaled to the range [0, height]. Usually you should set it to the logical pixel size
}

export type Rect = Point & Size;

export abstract class BaseElement {
  abstract id: string;

  // abstract indexId?: number; // markerId for web

  abstract attributes: {
    nodeType: NodeType;
    [key: string]: string;
  };

  abstract content: string;

  abstract rect: Rect;

  abstract center: [number, number];

  // abstract xpaths?: string[];

  abstract isVisible: boolean;
}

export interface ElementTreeNode<
  ElementType extends BaseElement = BaseElement,
> {
  node: ElementType | null;
  children: ElementTreeNode<ElementType>[];
}

export interface WebElementInfo extends ElementInfo {
  zoom: number;
}

export type LocateResultElement = {
  description: string; // the description of the element
  /**
   * Authoritative target point in original screenshot coordinates.
   * For model results, first take the midpoint of the raw bbox (or use the raw
   * point), then map that point to the original screenshot. Normalized coordinates
   * are rounded during pixel mapping. Never derive it from the mapped rect: minimizing coordinate
   * conversions avoids unnecessary precision loss. Convert this center to
   * device coordinates when computing the final click point.
   */
  center: [number, number];
  /**
   * Preserves the mapped original model bbox or an intermediate bbox from the
   * DeepLocate pipeline. Used only as region metadata for DeepLocate cropping;
   * never use it to compute a click point or recompute center. Click coordinates
   * must be calculated directly from the already resolved center.
   */
  rect?: Rect;
  /**
   * Web-only compatibility field returned by `Agent.aiLocate()`.
   * It is the ratio between physical screenshot pixels and logical CSS pixels.
   */
  dpr?: number;
};

export type AIUsageInfo = Record<string, any> & {
  prompt_tokens: number | undefined;
  completion_tokens: number | undefined;
  total_tokens: number | undefined;
  cached_input: number | undefined;
  /** Duration of the final successful request attempt, in milliseconds. */
  time_cost: number | undefined;
  /** Request duration including all attempts and retry waits, excluding preparation, in milliseconds. */
  total_time_cost?: number;
  /** Request retries performed within this call; excludes semantic parse retries. */
  request_retry_count?: number;
  /** Additional model calls caused by parsing failures before this call in the current parse loop. */
  parse_retry_count?: number;
  /** Actual protocol used for the model call, resolved by Midscene. */
  request_kind?: 'chat-completion' | 'responses' | 'codex' | 'system-one';
  /** Why a task uses the default model instead of its configured specialist. */
  modelFallback?: {
    requestedModel: string;
    requestedSlot: string;
    taskType: string;
    reason: string;
  };
  /** Whether the model call used streaming, after resolving call options. */
  stream?: boolean;
  model_name: string | undefined;
  model_description: string | undefined;
  /**
   * Raw top-level `.model` value returned by the model service response.
   */
  response_model_name: string | undefined;
  /**
   * Semantic intent of the model call, such as default, planning, or insight.
   */
  intent: string | undefined;
  /**
   * Config slot where the model config was resolved from. For example, a
   * planning call may use the default slot when no planning model is configured.
   */
  slot: string | undefined;
  request_id: string | undefined;
};
