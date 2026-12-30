import type { ModelRuntime } from '@/ai-model/models';
import { getMidsceneLocationSchema } from '@/common';
import { getMidsceneDistanceSchema } from '@/distance-schema';
import type {
  ActionScrollParam,
  DeviceAction,
  ExecutorContext,
  LocateResultElement,
  ScrollState,
} from '@/types';
import type { ElementNode } from '@midscene/shared/extractor';
import { getDebug } from '@midscene/shared/logger';
import { _keyDefinitions } from '@midscene/shared/us-keyboard-layout';
import { z } from 'zod';
import type {
  ElementCacheFeature,
  Rect,
  Size,
  UIContext,
  UITreeSnapshot,
} from '../types';
import { type InputStrategy, inputStrategies } from './input-strategy';

export interface FileChooserHandler {
  accept(files: string[]): Promise<void>;
}

export interface FileChooserRegistration {
  dispose: () => void;
  getError: () => Error | undefined | Promise<Error | undefined>;
}

export interface MjpegStreamFrame {
  /** Raw base64-encoded image bytes WITHOUT a `data:image/...;base64,` prefix. */
  data: string;
  contentType?: string;
}

export interface MjpegStreamHandle {
  stop(): void | Promise<void>;
}

export interface MjpegStreamOptions {
  signal?: AbortSignal;
  onFrame(frame: MjpegStreamFrame): void;
  onError?(error: unknown): void;
}

/**
 * A cheap, not-yet-decoded handle to one screen frame from a
 * {@link DeviceFrameSource}. `ref` is platform-specific (a raw H.264 keyframe
 * buffer on Android, an already-encoded JPEG data URL on iOS/web) and must not
 * be interpreted by callers — pass it back to `decode()` to materialize.
 */
export interface DeviceFrameRef {
  ref: unknown;
  capturedAt: number;
}

/**
 * A continuous screen-frame source opened via
 * {@link AbstractInterface.openFrameSource}. Designed for deferred decoding:
 * grabbing `latest()` is near-zero cost, so observers can sample at a steady
 * cadence and pay any decode cost only once, for the frames they keep.
 */
export interface DeviceFrameSource {
  /** Latest frame handle, near-zero cost. Null until the first frame arrives. */
  latest(): DeviceFrameRef | null;
  /**
   * Materialize frame handles into `data:image/...;base64,` URLs, preserving
   * order. Possibly expensive (e.g. one ffmpeg run per unique frame on
   * Android) — call once with the sampled handles, never per tick.
   */
  decode(refs: DeviceFrameRef[]): Promise<string[]>;
  /** Release the source (stop streams/subscriptions it started). */
  stop(): Promise<void> | void;
}

/** A point in device-pixel coordinates on the screen. */
export interface PointerPoint {
  x: number;
  y: number;
}

/** Low-level swipe gesture implemented by touch or pointer-backed devices. */
export type SwipeInputPrimitive = (
  start: PointerPoint,
  end: PointerPoint,
  opts?: { duration?: number; repeat?: number },
) => Promise<void>;

/** The physical input source used to execute and describe a swipe. */
export type SwipeInputMode = 'touch' | 'mouse';

/** A resolved swipe capability and the input semantics exposed to the model. */
export interface ResolvedSwipeInputPrimitive {
  swipe: SwipeInputPrimitive;
  inputMode: SwipeInputMode;
}

/** Opt-in desktop input routing. The token identifies a recording, never an OS handle. */
interface KeyboardFocusOptions {
  /** Bind the window activated by a tap and restore it for subsequent typing and shortcuts. */
  keyboardFocusSession?: string;
}

export interface PointerInputPrimitives {
  tap(
    p: PointerPoint,
    opts?: KeyboardFocusOptions & { duration?: number },
  ): Promise<void>;
  doubleClick?(p: PointerPoint): Promise<void>;
  rightClick?(p: PointerPoint): Promise<void>;
  middleClick?(p: PointerPoint): Promise<void>;
  hover?(p: PointerPoint): Promise<void>;
  longPress?(p: PointerPoint, opts?: { duration?: number }): Promise<void>;
  dragAndDrop?(from: PointerPoint, to: PointerPoint): Promise<void>;
  swipe?: SwipeInputPrimitive;
}

export interface TouchInputPrimitives {
  swipe: SwipeInputPrimitive;
  pinch?(
    center: PointerPoint,
    opts: { startDistance: number; endDistance: number; duration: number },
  ): Promise<void>;
}

export interface KeyboardInputPrimitives {
  keyboardPress(
    keyName: string,
    opts?: KeyboardFocusOptions & { target?: unknown },
  ): Promise<void>;
  cursorMove?(direction: 'left' | 'right', times?: number): Promise<void>;
  typeText(
    value: string,
    opts?: KeyboardFocusOptions & {
      autoDismissKeyboard?: boolean;
      keyboardDismissStrategy?: 'esc-first' | 'back-first';
      keyboardTypeDelay?: number;
      inputStrategy?: InputStrategy;
      target?: unknown;
      replace?: boolean;
      focusOnly?: boolean;
      /** @internal Custom readiness replaces optional post-input settling. */
      skipDefaultWait?: boolean;
    },
  ): Promise<void>;
  clearInput(target?: unknown): Promise<void>;
}

export interface ScrollInputPrimitives {
  scroll(
    param: ActionScrollParam,
    opts?: { skipDefaultWait?: boolean },
  ): Promise<void>;
}

export interface SystemInputPrimitives {
  backButton?(): Promise<void>;
  homeButton?(): Promise<void>;
  recentAppsButton?(): Promise<void>;
}

export interface InputPrimitives {
  pointer?: PointerInputPrimitives;
  keyboard?: KeyboardInputPrimitives;
  touch?: TouchInputPrimitives;
  scroll?: ScrollInputPrimitives;
  system?: SystemInputPrimitives;
}

/**
 * Resolve the canonical swipe capability for an input collection.
 * Touch remains preferred for devices that expose both capabilities; desktop
 * devices can fall back to a pointer-backed primary-button gesture.
 */
export function resolveSwipeInputPrimitive(
  input: Pick<InputPrimitives, 'pointer' | 'touch'>,
): ResolvedSwipeInputPrimitive | undefined {
  if (input.touch?.swipe) {
    return { swipe: input.touch.swipe, inputMode: 'touch' };
  }
  if (input.pointer?.swipe) {
    return { swipe: input.pointer.swipe, inputMode: 'mouse' };
  }
  return undefined;
}

export interface MobileInputPrimitives extends InputPrimitives {
  pointer: PointerInputPrimitives & {
    doubleClick(p: PointerPoint): Promise<void>;
    longPress(p: PointerPoint, opts?: { duration?: number }): Promise<void>;
    dragAndDrop(from: PointerPoint, to: PointerPoint): Promise<void>;
  };
  keyboard: KeyboardInputPrimitives;
  touch: TouchInputPrimitives;
}

export interface BrowserInputPrimitives extends InputPrimitives {
  pointer: PointerInputPrimitives & {
    doubleClick(p: PointerPoint): Promise<void>;
    rightClick(p: PointerPoint): Promise<void>;
    hover(p: PointerPoint): Promise<void>;
    dragAndDrop(from: PointerPoint, to: PointerPoint): Promise<void>;
    longPress(p: PointerPoint, opts?: { duration?: number }): Promise<void>;
  };
  keyboard: KeyboardInputPrimitives;
  scroll: ScrollInputPrimitives;
  touch: TouchInputPrimitives;
}

export interface ComputerInputPrimitives extends InputPrimitives {
  pointer: PointerInputPrimitives & {
    doubleClick(p: PointerPoint): Promise<void>;
    rightClick(p: PointerPoint): Promise<void>;
    hover(p: PointerPoint): Promise<void>;
    dragAndDrop(from: PointerPoint, to: PointerPoint): Promise<void>;
  };
  keyboard: KeyboardInputPrimitives;
  scroll: ScrollInputPrimitives;
}

export abstract class AbstractInterface {
  abstract interfaceType: string;

  /** Capture a screenshot and its logical coordinate size in one observation. */
  captureScreenshotWithSize?(): Promise<{ screenshot: string; size: Size }>;
  abstract screenshotBase64(): Promise<string>;
  abstract size(): Promise<Size>;
  abstract actionSpace(): DeviceAction[];

  abstract cacheFeatureForPoint?(
    center: [number, number],
    options?: {
      targetDescription?: string;
      userContext?: string;
      modelRuntime?: ModelRuntime;
    },
  ): Promise<ElementCacheFeature>;
  abstract rectMatchesCacheFeature?(
    feature: ElementCacheFeature,
  ): Promise<Rect>;

  abstract getUITree?(): Promise<UITreeSnapshot>;

  abstract destroy?(): Promise<void>;

  abstract describe?(): string;
  abstract beforeInvokeAction?(
    actionName: string,
    param: any,
    signal?: AbortSignal,
  ): Promise<void>;
  abstract afterInvokeAction?(
    actionName: string,
    param: any,
    signal?: AbortSignal,
  ): Promise<void>;

  /** Platform readiness heuristics, skipped when a custom action waiter takes over. */
  async defaultActionWait?(
    _actionName: string,
    _param: any,
    _signal?: AbortSignal,
  ): Promise<void> {}

  /** Optional target-relative scroll evidence. Return undefined when identity cannot be established. */
  captureScrollState?(
    param: ActionScrollParam,
  ): Promise<ScrollState | undefined>;

  // for web only
  registerFileChooserListener?(
    handler: (chooser: FileChooserHandler) => Promise<void>,
  ): Promise<FileChooserRegistration>;

  // @deprecated do NOT extend this method
  abstract getElementsNodeTree?: () => Promise<ElementNode>;

  // @deprecated do NOT extend this method
  abstract url?: () => string | Promise<string>;

  // @deprecated do NOT extend this method
  abstract evaluateJavaScript?<T = any>(script: string): Promise<T>;

  /**
   * Get the current device-local time as a formatted string.
   * Prefer this for user-visible time because timestamps alone do not preserve
   * the target device's timezone when formatted on the host machine.
   */
  getDeviceLocalTimeString?(format?: string): Promise<string>;

  /** URL of native MJPEG stream for real-time screen preview (e.g. WDA MJPEG server) */
  mjpegStreamUrl?: string;

  /**
   * Optional continuous frame source for UI observation (`startObserving`).
   * Devices that maintain a continuous frame stream — scrcpy on Android, WDA
   * MJPEG on iOS, CDP screencast on web — implement this so an observer can
   * sample the screen far faster than repeated `screenshotBase64()` calls,
   * catching short-lived UI (toasts, carousels, transitions).
   *
   * The contract enables DEFERRED decoding: `latest()` returns a cheap opaque
   * handle (e.g. a raw H.264 keyframe on Android) with no per-frame decode
   * cost, and `decode()` materializes only the handles that were actually
   * sampled — once, at the end of the observation window.
   */
  openFrameSource?(): Promise<DeviceFrameSource | undefined>;

  /**
   * Optional in-process MJPEG frame producer. Implementations can push raw
   * base64 frames here when there is no standalone native MJPEG URL, e.g.
   * Chromium CDP Page.startScreencast for web previews.
   */
  startMjpegStream?(
    options: MjpegStreamOptions,
  ): MjpegStreamHandle | undefined | Promise<MjpegStreamHandle | undefined>;

  /**
   * Optional hook used after a UI action to push a fresh frame on the active
   * MJPEG stream. Set `force` after navigation to replace a transient loading
   * frame even when the screencast has already emitted one. Implementations
   * should be a no-op when no stream is active.
   */
  flushPendingVisualUpdate?(force?: boolean): Promise<void>;

  /**
   * Optional non-blocking variant of `flushPendingVisualUpdate`. Keyboard-
   * heavy preview interactions can schedule a coalesced refresh here without
   * stalling the input hot path; `force` preserves a requested navigation
   * refresh while work is already queued.
   */
  schedulePendingVisualUpdate?(force?: boolean): void;

  /**
   * Optional navigation state probe for browser-like interfaces, used to drive
   * loading indicators in playground UIs. Returning `undefined` means the
   * interface does not expose this concept.
   */
  navigationState?(): Promise<{ isLoading: boolean }>;

  /**
   * Low-level device input surface. Platform implementations expose transport
   * primitives here; higher-level AI actions and manual pointer dispatch should
   * adapt to this instead of duplicating platform gesture logic.
   */
  inputPrimitives?: InputPrimitives;
}

// Generic function to define actions with proper type inference
// TRuntime allows specifying a different type for the runtime parameter (after location resolution)
// TReturn allows specifying the return type of the action
export const defineAction = <
  TSchema extends z.ZodType | undefined = undefined,
  TRuntime = TSchema extends z.ZodType ? z.infer<TSchema> : undefined,
  TReturn = any,
>(
  config: {
    name: string;
    description: string;
    interfaceAlias?: string;
    paramSchema?: TSchema;
    call: (
      param: TRuntime,
      context?: ExecutorContext,
    ) => Promise<TReturn> | TReturn;
  } & Partial<
    Omit<
      DeviceAction<TRuntime, TReturn>,
      'name' | 'description' | 'interfaceAlias' | 'paramSchema' | 'call'
    >
  >,
): DeviceAction<TRuntime, TReturn> => {
  return config as any; // Type assertion needed because schema validation type differs from runtime type
};

function pointFromLocate(
  locate: LocateResultElement | undefined,
  missingMessage: string,
): PointerPoint {
  if (!locate) {
    throw new Error(missingMessage);
  }
  return { x: locate.center[0], y: locate.center[1] };
}

function defineLocatedPointAction<
  TSchema extends z.ZodType,
  TParam extends { locate: LocateResultElement },
>(config: {
  name: string;
  supportedBySystemOne?: boolean;
  description: string;
  interfaceAlias?: string;
  paramSchema: TSchema;
  sample: DeviceAction<TParam>['sample'];
  missingLocateMessage: string;
  call: (point: PointerPoint, param: TParam) => Promise<void>;
}): DeviceAction<TParam> {
  return defineAction<TSchema, TParam>({
    name: config.name,
    supportedBySystemOne: config.supportedBySystemOne,
    description: config.description,
    interfaceAlias: config.interfaceAlias,
    paramSchema: config.paramSchema,
    sample: config.sample,
    call: async (param) => {
      await config.call(
        pointFromLocate(param.locate, config.missingLocateMessage),
        param,
      );
    },
  });
}

// Tap
export const actionTapParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe('The element to be tapped'),
});
export type ActionTapParam = {
  locate: LocateResultElement;
};

export const defineActionTap = (
  tap: PointerInputPrimitives['tap'],
): DeviceAction<ActionTapParam> => {
  return defineLocatedPointAction<typeof actionTapParamSchema, ActionTapParam>({
    name: 'Tap',
    supportedBySystemOne: true,
    description: 'Tap the element',
    interfaceAlias: 'aiTap',
    paramSchema: actionTapParamSchema,
    sample: {
      locate: { prompt: 'the "Submit" button' },
    },
    missingLocateMessage: 'Element not found, cannot tap',
    call: async (point) => {
      await tap(point);
    },
  });
};

export const registerFileChooserAcceptParamSchema = z.object({
  files: z
    .union([z.string(), z.array(z.string())])
    .describe(
      "File path(s) within the current act call's fileChooserAllowedDir to use whenever a later action triggers a file chooser. fileChooserAllowedDir must be provided for this action. This setting replaces any previously registered file path(s).",
    ),
});
export type RegisterFileChooserAcceptParam = {
  files: string | string[];
};

export const defineActionRegisterFileChooserAccept = (
  register: (files: string | string[]) => Promise<void>,
): DeviceAction<RegisterFileChooserAcceptParam> => {
  return defineAction<
    typeof registerFileChooserAcceptParamSchema,
    RegisterFileChooserAcceptParam
  >({
    name: 'RegisterFileChooserAccept',
    description:
      'Configure files for file chooser dialogs triggered by later actions in this act call',
    interfaceAlias: 'registerFileChooserAccept',
    paramSchema: registerFileChooserAcceptParamSchema,
    sample: {
      files: ['fixtures/document.pdf'],
    },
    call: async (param) => {
      await register(param.files);
    },
  });
};

// RightClick
export const actionRightClickParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe(
    'The element to be right clicked',
  ),
});
export type ActionRightClickParam = {
  locate: LocateResultElement;
};

export const defineActionRightClick = (
  rightClick: NonNullable<PointerInputPrimitives['rightClick']>,
): DeviceAction<ActionRightClickParam> => {
  return defineLocatedPointAction<
    typeof actionRightClickParamSchema,
    ActionRightClickParam
  >({
    name: 'RightClick',
    supportedBySystemOne: true,
    description: 'Right click the element',
    interfaceAlias: 'aiRightClick',
    paramSchema: actionRightClickParamSchema,
    sample: {
      locate: { prompt: 'the file icon on the desktop' },
    },
    missingLocateMessage: 'Element not found, cannot right click',
    call: async (point) => {
      await rightClick(point);
    },
  });
};

// MiddleClick
export const actionMiddleClickParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe(
    'The element to be middle clicked',
  ),
});
export type ActionMiddleClickParam = {
  locate: LocateResultElement;
};

export const defineActionMiddleClick = (
  middleClick: NonNullable<PointerInputPrimitives['middleClick']>,
): DeviceAction<ActionMiddleClickParam> => {
  return defineLocatedPointAction<
    typeof actionMiddleClickParamSchema,
    ActionMiddleClickParam
  >({
    name: 'MiddleClick',
    description: 'Middle click the element',
    interfaceAlias: 'aiMiddleClick',
    paramSchema: actionMiddleClickParamSchema,
    sample: {
      locate: { prompt: 'the link to open in a new tab' },
    },
    missingLocateMessage: 'Element not found, cannot middle click',
    call: async (point) => {
      await middleClick(point);
    },
  });
};

// DoubleClick
export const actionDoubleClickParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe(
    'The element to be double clicked',
  ),
});
export type ActionDoubleClickParam = {
  locate: LocateResultElement;
};

export const defineActionDoubleClick = (
  doubleClick: NonNullable<PointerInputPrimitives['doubleClick']>,
): DeviceAction<ActionDoubleClickParam> => {
  return defineLocatedPointAction<
    typeof actionDoubleClickParamSchema,
    ActionDoubleClickParam
  >({
    name: 'DoubleClick',
    supportedBySystemOne: true,
    description: 'Double click the element',
    interfaceAlias: 'aiDoubleClick',
    paramSchema: actionDoubleClickParamSchema,
    sample: {
      locate: { prompt: 'the folder icon' },
    },
    missingLocateMessage: 'Element not found, cannot double click',
    call: async (point) => {
      await doubleClick(point);
    },
  });
};

// Hover
export const actionHoverParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe('The element to be hovered'),
});
export type ActionHoverParam = {
  locate: LocateResultElement;
};

export const defineActionHover = (
  hover: NonNullable<PointerInputPrimitives['hover']>,
): DeviceAction<ActionHoverParam> => {
  return defineLocatedPointAction<
    typeof actionHoverParamSchema,
    ActionHoverParam
  >({
    name: 'Hover',
    supportedBySystemOne: true,
    description: 'Move the mouse to the element',
    interfaceAlias: 'aiHover',
    paramSchema: actionHoverParamSchema,
    sample: {
      locate: { prompt: 'the navigation menu item "Products"' },
    },
    missingLocateMessage: 'Element not found, cannot hover',
    call: async (point) => {
      await hover(point);
    },
  });
};

// Input
const inputLocateDescription =
  'the position of the placeholder or text content in the target input field. If there is no content, locate the center of the input field.';
export const actionInputParamSchema = z.object({
  value: z
    .union([z.string(), z.number()])
    .transform((val) => String(val))
    .describe(
      'The text to input. Provide the final content for replace mode, only the inserted characters for typeOnly mode, or an empty string when using clear mode to remove existing text.',
    ),
  locate: getMidsceneLocationSchema()
    .describe(inputLocateDescription)
    .optional(),
  mode: z
    .enum(['replace', 'clear', 'typeOnly'])
    .default('replace')
    .describe(
      'Input mode: "replace" (default) - clear the field and input the value; "typeOnly" - type the value directly without clearing the field first, and should be set explicitly for incremental edits after moving the cursor; "clear" - clear the field without inputting new text.',
    ),
  autoDismissKeyboard: z
    .boolean()
    .optional()
    .describe(
      'If true, the keyboard will be dismissed after the input is completed. Do not set it unless the user asks you to do so.',
    ),
  keyboardTypeDelay: z
    .number()
    .finite()
    .nonnegative()
    .optional()
    .describe(
      'Delay in milliseconds between keystrokes when typing. Passed through from device/user configuration. Do not set it unless the user asks you to do so.',
    ),
  inputStrategy: z
    .enum(inputStrategies)
    .optional()
    .describe(
      'Text input strategy: "legacy" (default) preserves the current platform behavior; "sequential" enters one Unicode code point at a time; "bulk" sends the complete text through one platform input operation when supported and requires keyboardTypeDelay to be omitted or set to 0. Do not set it unless the user asks you to do so.',
    ),
});
export type ActionInputParam = {
  value: string;
  locate?: LocateResultElement;
  mode?: 'replace' | 'clear' | 'typeOnly' | 'append';
  autoDismissKeyboard?: boolean;
  keyboardTypeDelay?: number;
  inputStrategy?: InputStrategy;
};

export const defineActionInput = (
  keyboard: KeyboardInputPrimitives,
): DeviceAction<ActionInputParam> => {
  return defineAction<typeof actionInputParamSchema, ActionInputParam>({
    name: 'Input',
    description: 'Input the value into the element',
    interfaceAlias: 'aiInput',
    paramSchema: actionInputParamSchema,
    sample: {
      value: 'test@example.com',
      locate: { prompt: 'the email input field' },
    },
    call: async (param, context) => {
      // backward compat: convert deprecated 'append' to 'typeOnly'
      if ((param.mode as string) === 'append') {
        param.mode = 'typeOnly';
      }

      if (param.mode === 'clear') {
        await keyboard.clearInput(param.locate);
        return;
      }

      if (!param || !param.value) {
        return;
      }

      await keyboard.typeText(param.value, {
        target: param.locate,
        replace: param.mode !== 'typeOnly',
        autoDismissKeyboard: param.autoDismissKeyboard,
        keyboardTypeDelay: param.keyboardTypeDelay,
        inputStrategy: param.inputStrategy,
        ...(context?.skipDefaultWait ? { skipDefaultWait: true } : {}),
      });
    },
  });
};

// KeyboardPress
export const actionKeyboardPressParamSchema = z.object({
  locate: getMidsceneLocationSchema()
    .describe(
      'The optional element to click before pressing the key. Omit this when the key should operate on the currently focused element, especially when copying or cutting an existing text selection.',
    )
    .optional(),
  keyName: z
    .string()
    .describe(
      "The key to be pressed. Use '+' for key combinations, e.g., 'Control+A', 'Shift+Enter'",
    ),
});
export type ActionKeyboardPressParam = {
  locate?: LocateResultElement;
  keyName: string;
};

export const defineActionKeyboardPress = (
  keyboardPress: KeyboardInputPrimitives['keyboardPress'],
): DeviceAction<ActionKeyboardPressParam> => {
  return defineAction<
    typeof actionKeyboardPressParamSchema,
    ActionKeyboardPressParam
  >({
    name: 'KeyboardPress',
    description:
      'Press a key or key combination, like "Enter", "Tab", "Escape", or "Control+A", "Shift+Enter". Do not use this to type text. Omit locate to operate on the current focus without clicking again, especially for Copy or Cut after text has been selected.',
    interfaceAlias: 'aiKeyboardPress',
    paramSchema: actionKeyboardPressParamSchema,
    sample: {
      keyName: 'Enter',
    },
    call: async (param) => {
      await keyboardPress(param.keyName, {
        target: param.locate,
      });
    },
  });
};

// Scroll
export const actionScrollParamSchema = z.object({
  scrollType: z
    .enum([
      'singleAction',
      'scrollToBottom',
      'scrollToTop',
      'scrollToRight',
      'scrollToLeft',
    ])
    .default('singleAction')
    .describe(
      'The scroll behavior: "singleAction" for a single scroll action, "scrollToBottom" for scrolling all the way to the bottom by rapidly scrolling 5-10 times (skipping intermediate content until reaching the bottom), "scrollToTop" for scrolling all the way to the top by rapidly scrolling 5-10 times (skipping intermediate content until reaching the top), "scrollToRight" for scrolling all the way to the right by rapidly scrolling multiple times, "scrollToLeft" for scrolling all the way to the left by rapidly scrolling multiple times',
    ),
  direction: z
    .enum(['down', 'up', 'right', 'left'])
    .default('down')
    .describe(
      'The direction toward the off-screen content to reveal. Quick mapping: want to see content below the current viewport -> "down"; above -> "up"; to the left -> "left"; to the right -> "right". This does not describe the movement direction of the content currently visible on the screen. Only effective when scrollType is "singleAction".',
    ),
  distance: getMidsceneDistanceSchema()
    .positive()
    .nullable()
    .optional()
    .describe(
      'Positive requested scroll amount in screen-coordinate units. On touch platforms, it controls the length of the swipe gesture used to scroll; on web and desktop platforms, it controls or approximates the wheel scroll delta. Only effective when scrollType is "singleAction".',
    ),
  locate: getMidsceneLocationSchema()
    .optional()
    .describe(
      'Describe the target element to be scrolled on, like "the table" or "the list" or "the content area" or "the scrollable area". Do NOT provide a general intent like "scroll to find some element"',
    ),
});

export const defineActionScroll = (
  scroll: ScrollInputPrimitives['scroll'],
): DeviceAction<ActionScrollParam> => {
  return defineAction<typeof actionScrollParamSchema, ActionScrollParam>({
    name: 'Scroll',
    description:
      'Scroll a page or scrollable region to reveal off-screen content. Use Scroll when the goal is to browse content outside the current viewport. For direct gesture interactions, such as adjusting a slider or wheel picker, switching between paged cards or images, following an on-screen swipe gesture to continue or dismiss, or swiping an item to delete it, use Swipe instead if available in the current Action Space. Supports scrollToBottom/scrollToTop for boundary navigation. Default: direction `down`, scrollType `singleAction`, distance `null`.',
    interfaceAlias: 'aiScroll',
    paramSchema: actionScrollParamSchema,
    sample: {
      direction: 'down',
      scrollType: 'singleAction',
      locate: { prompt: 'the center of the product list area' },
    },
    call: async (param, context) => {
      if (context?.skipDefaultWait)
        await scroll(param, { skipDefaultWait: true });
      else await scroll(param);
    },
  });
};

// DragAndDrop
export const actionDragAndDropParamSchema = z.object({
  from: getMidsceneLocationSchema().describe('The position to be dragged'),
  to: getMidsceneLocationSchema().describe('The position to be dropped'),
});
export type ActionDragAndDropParam = {
  from: LocateResultElement;
  to: LocateResultElement;
};

export const defineActionDragAndDrop = (
  dragAndDrop: NonNullable<PointerInputPrimitives['dragAndDrop']>,
): DeviceAction<ActionDragAndDropParam> => {
  return defineAction<
    typeof actionDragAndDropParamSchema,
    ActionDragAndDropParam
  >({
    name: 'DragAndDrop',
    description:
      'Pick up a specific UI element and move it to a new position (e.g., reorder a card, move a file into a folder, sort list items). The element itself moves with your finger/mouse.',
    interfaceAlias: 'aiDragAndDrop',
    paramSchema: actionDragAndDropParamSchema,
    sample: {
      from: { prompt: 'the "report.pdf" file icon' },
      to: { prompt: 'the upload drop zone' },
    },
    call: async (param) => {
      const from = param.from;
      const to = param.to;
      if (!from) {
        throw new Error('missing "from" param for drag and drop');
      }
      if (!to) {
        throw new Error('missing "to" param for drag and drop');
      }
      await dragAndDrop(
        { x: from.center[0], y: from.center[1] },
        { x: to.center[0], y: to.center[1] },
      );
    },
  });
};

export const ActionLongPressParamSchema = z.object({
  locate: getMidsceneLocationSchema().describe(
    'The element to be long pressed',
  ),
  duration: z
    .number()
    .optional()
    .describe('Long press duration in milliseconds'),
});

export type ActionLongPressParam = {
  locate: LocateResultElement;
  duration?: number;
};
export const defineActionLongPress = (
  longPress: NonNullable<PointerInputPrimitives['longPress']>,
): DeviceAction<ActionLongPressParam> => {
  return defineLocatedPointAction<
    typeof ActionLongPressParamSchema,
    ActionLongPressParam
  >({
    name: 'LongPress',
    description: 'Long press the element',
    interfaceAlias: 'aiLongPress',
    paramSchema: ActionLongPressParamSchema,
    sample: {
      locate: { prompt: 'the message bubble' },
    },
    missingLocateMessage: 'LongPress requires an element to be located',
    call: async (point, param) => {
      await longPress(point, { duration: param.duration });
    },
  });
};

function createActionSwipeParamSchema(inputMode: SwipeInputMode) {
  const movementSource = inputMode === 'touch' ? 'finger' : 'pointer';

  return z.object({
    start: getMidsceneLocationSchema()
      .optional()
      .describe(
        `Optional starting point of the ${movementSource} movement. Available in both relative and endpoint forms. If omitted, the center of the page is used.`,
      ),
    direction: z
      .enum(['up', 'down', 'left', 'right'])
      .optional()
      .describe(
        `${movementSource === 'finger' ? 'Finger' : 'Pointer'} movement direction. Quick mapping: move the ${movementSource} or content upward -> "up"; downward -> "down"; leftward -> "left"; rightward -> "right". Required together with a positive distance for a relative swipe. Omit when using end.`,
      ),
    distance: getMidsceneDistanceSchema()
      .finite()
      .positive()
      .optional()
      .describe(
        `Positive length of the ${movementSource} movement in pixels. Required together with direction for a relative swipe. Omit when using end.`,
      ),
    end: getMidsceneLocationSchema()
      .optional()
      .describe(
        `Endpoint of the ${movementSource} movement. Use for an endpoint swipe, optionally with start. Do not provide direction or distance when using end.`,
      ),
    duration: z
      .number()
      .finite()
      .positive()
      .default(300)
      .describe('Duration of the swipe gesture in milliseconds'),
    repeat: z
      .number()
      .finite()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'The number of times to repeat the swipe gesture. 1 for default, 0 for continuous mode capped at 10 repeats',
      ),
  });
}

// Preserve the historical touch-oriented public schema. Desktop actions use
// an equivalent schema with mouse-specific descriptions at definition time.
export const ActionSwipeParamSchema = createActionSwipeParamSchema('touch');

export type ActionSwipeParam = {
  start?: LocateResultElement;
  direction?: 'up' | 'down' | 'left' | 'right';
  distance?: number;
  end?: LocateResultElement;
  duration?: number;
  repeat?: number;
};

export function normalizeSwipeParam(
  param: ActionSwipeParam,
  screenSize: { width: number; height: number },
): {
  startPoint: { x: number; y: number };
  endPoint: { x: number; y: number };
  duration: number;
  repeatCount: number;
} {
  const { width, height } = screenSize;
  const { start, end } = param;

  const duration = param.duration ?? 300;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('duration must be a positive finite number');
  }

  const repeatCount = param.repeat ?? 1;
  if (
    !Number.isFinite(repeatCount) ||
    !Number.isInteger(repeatCount) ||
    repeatCount < 0
  ) {
    throw new Error('repeat must be a non-negative finite integer');
  }

  const startPoint = start
    ? { x: start.center[0], y: start.center[1] }
    : { x: width / 2, y: height / 2 };

  const endPoint = (() => {
    if (end) {
      if (param.direction !== undefined || param.distance !== undefined) {
        throw new Error(
          'Invalid Swipe parameters: "end" cannot be combined with "direction" or "distance". Use "end", optionally with "start", for an endpoint swipe.',
        );
      }

      return { x: end.center[0], y: end.center[1] };
    }

    if (param.direction === undefined || param.distance === undefined) {
      throw new Error(
        'Invalid Swipe parameters: a relative swipe requires both "direction" and a positive "distance".',
      );
    }

    if (!Number.isFinite(param.distance) || param.distance <= 0) {
      throw new Error(
        'Invalid Swipe parameters: "distance" must be a positive number.',
      );
    }

    return {
      x:
        startPoint.x +
        (param.direction === 'right'
          ? param.distance
          : param.direction === 'left'
            ? -param.distance
            : 0),
      y:
        startPoint.y +
        (param.direction === 'down'
          ? param.distance
          : param.direction === 'up'
            ? -param.distance
            : 0),
    };
  })();

  endPoint.x = Math.max(0, Math.min(endPoint.x, width));
  endPoint.y = Math.max(0, Math.min(endPoint.y, height));

  return {
    startPoint,
    endPoint,
    duration,
    repeatCount: repeatCount === 0 ? 10 : repeatCount,
  };
}

/** @deprecated Use {@link normalizeSwipeParam} instead. */
export const normalizeMobileSwipeParam = normalizeSwipeParam;

export const defineActionSwipe = (config: {
  swipe: SwipeInputPrimitive;
  size(): Promise<Size>;
  inputMode?: SwipeInputMode;
}): DeviceAction<ActionSwipeParam> => {
  const inputMode = config.inputMode ?? 'touch';
  return defineAction<typeof ActionSwipeParamSchema, ActionSwipeParam>({
    name: 'Swipe',
    description:
      inputMode === 'touch'
        ? 'Perform a touch gesture that directly manipulates the UI (e.g., adjust a continuous control such as a slider or wheel picker, switch between paged cards or images, follow an on-screen swipe gesture to continue or dismiss, or swipe an item to delete it). For browsing off-screen content in a page or scrollable region, use Scroll instead. Choose exactly one movement form: (1) relative swipe — provide "direction" and a positive "distance"; or (2) endpoint swipe — provide "end". "start" is optional for both forms and defaults to the center of the page. Do not combine "end" with "direction" or "distance".'
        : 'Perform a primary-mouse-button gesture that continuously presses and moves the pointer across the desktop UI. Use it to adjust a continuous control such as a slider or wheel picker, switch between paged cards or images, follow an on-screen swipe gesture to continue or dismiss, or swipe an item to delete it. For browsing off-screen content in a page or scrollable region, use Scroll instead. Choose exactly one movement form: (1) relative swipe — provide "direction" and a positive "distance"; or (2) endpoint swipe — provide "end". "start" is optional for both forms and defaults to the center of the page. Do not combine "end" with "direction" or "distance".',
    interfaceAlias: 'aiSwipe',
    paramSchema:
      inputMode === 'touch'
        ? ActionSwipeParamSchema
        : createActionSwipeParamSchema(inputMode),
    sample: {
      start: { prompt: 'center of the notification' },
      end: { prompt: 'upper edge of the screen' },
    },
    call: async (param) => {
      const { startPoint, endPoint, duration, repeatCount } =
        normalizeSwipeParam(param, await config.size());
      for (let i = 0; i < repeatCount; i++) {
        await config.swipe(startPoint, endPoint, { duration });
      }
    },
  });
};

// ClearInput
export const actionClearInputParamSchema = z.object({
  locate: getMidsceneLocationSchema()
    .describe('The input field to be cleared')
    .optional(),
});
export type ActionClearInputParam = {
  locate?: LocateResultElement;
};

export const defineActionClearInput = (
  clearInput: KeyboardInputPrimitives['clearInput'],
): DeviceAction<ActionClearInputParam> => {
  return defineAction<
    typeof actionClearInputParamSchema,
    ActionClearInputParam
  >({
    name: 'ClearInput',
    supportedBySystemOne: true,
    description: inputLocateDescription,
    interfaceAlias: 'aiClearInput',
    paramSchema: actionClearInputParamSchema,
    sample: {
      locate: { prompt: 'the search input field' },
    },
    call: async (param) => {
      await clearInput(param.locate);
    },
  });
};

// CursorMove
export const actionCursorMoveParamSchema = z.object({
  direction: z
    .enum(['left', 'right'])
    .describe('The direction to move the cursor'),
  times: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe(
      'The number of times to move the cursor in the specified direction',
    ),
});
export type ActionCursorMoveParam = {
  direction: 'left' | 'right';
  times?: number;
};

export const defineActionCursorMove = (config: {
  keyboard: Pick<KeyboardInputPrimitives, 'keyboardPress' | 'cursorMove'>;
  sleep?(timeMs: number): Promise<void>;
}): DeviceAction<ActionCursorMoveParam> => {
  return defineAction<
    typeof actionCursorMoveParamSchema,
    ActionCursorMoveParam
  >({
    name: 'CursorMove',
    description:
      'Move the text cursor (caret) left or right within an input field or text area. Use this to reposition the cursor without selecting text.',
    paramSchema: actionCursorMoveParamSchema,
    sample: {
      direction: 'left',
      times: 3,
    },
    call: async (param) => {
      const times = param.times ?? 1;
      if (config.keyboard.cursorMove) {
        await config.keyboard.cursorMove(param.direction, times);
        return;
      }

      const wait =
        config.sleep ??
        ((timeMs: number) =>
          new Promise<void>((resolve) => setTimeout(resolve, timeMs)));
      const arrowKey = param.direction === 'left' ? 'ArrowLeft' : 'ArrowRight';
      for (let i = 0; i < times; i++) {
        await config.keyboard.keyboardPress(arrowKey);
        await wait(100);
      }
    },
  });
};

// Pinch
export const ActionPinchParamSchema = z.object({
  locate: getMidsceneLocationSchema()
    .optional()
    .describe(
      'The element to pinch on. If not specified, the center of the screen will be used',
    ),
  direction: z
    .enum(['in', 'out'])
    .describe(
      'Pinch direction. "in" = pinch fingers together (zoom out / shrink), "out" = spread fingers apart (zoom in / enlarge).',
    ),
  distance: getMidsceneDistanceSchema()
    .positive()
    .optional()
    .describe(
      'The amount by which the distance between the two fingers changes, in pixels. Defaults to a quarter of the shorter screen dimension.',
    ),
  duration: z
    .number()
    .default(500)
    .optional()
    .describe('Duration of the pinch gesture in milliseconds'),
});

export type ActionPinchParam = {
  locate?: LocateResultElement;
  direction: 'in' | 'out';
  distance?: number;
  duration?: number;
};

export const defineActionPinch = (config: {
  pinch: TouchInputPrimitives['pinch'];
  size(): Promise<Size>;
}): DeviceAction<ActionPinchParam> | undefined => {
  if (!config.pinch) {
    return undefined;
  }

  return defineAction<typeof ActionPinchParamSchema, ActionPinchParam>({
    name: 'Pinch',
    description:
      'Perform a two-finger pinch gesture. Use direction "in" to pinch fingers together (zoom out), or "out" to spread fingers apart (zoom in). Optionally specify distance for the amount by which the distance between the two fingers changes.',
    interfaceAlias: 'aiPinch',
    paramSchema: ActionPinchParamSchema,
    sample: {
      locate: { prompt: 'the map area' },
      direction: 'out',
      distance: 200,
    },
    call: async (param) => {
      const { centerX, centerY, startDistance, endDistance, duration } =
        normalizePinchParam(param, await config.size());
      await config.pinch?.(
        { x: centerX, y: centerY },
        { startDistance, endDistance, duration },
      );
    },
  });
};

export function normalizePinchParam(
  param: ActionPinchParam,
  screenSize: { width: number; height: number },
): {
  centerX: number;
  centerY: number;
  startDistance: number;
  endDistance: number;
  duration: number;
} {
  const { width, height } = screenSize;
  const element = param.locate;
  const centerX = element
    ? Math.round(element.center[0])
    : Math.round(width / 2);
  const centerY = element
    ? Math.round(element.center[1])
    : Math.round(height / 2);
  const duration = param.duration ?? 500;

  const baseDistance = Math.round(Math.min(width, height) / 4);
  const fingerDistance = param.distance ?? baseDistance;

  const startDistance = baseDistance;
  const endDistance =
    param.direction === 'out'
      ? baseDistance + fingerDistance
      : Math.max(10, baseDistance - fingerDistance);

  return { centerX, centerY, startDistance, endDistance, duration };
}

export interface MobileInputActionContext {
  input: MobileInputPrimitives;
  size(): Promise<Size>;
  sleep?(timeMs: number): Promise<void>;
  getDefaultAutoDismissKeyboard?(): boolean | undefined;
  systemActions?: SystemInputActionOptions;
}

export interface SystemInputActionConfig {
  name: string;
  supportedBySystemOne?: boolean;
  description: string;
  interfaceAlias?: string;
  delayBeforeRunner?: number;
  delayAfterRunner?: number;
}

export interface SystemInputActionOptions {
  backButton?: SystemInputActionConfig;
  homeButton?: SystemInputActionConfig;
  recentAppsButton?: SystemInputActionConfig;
}

export interface InputPrimitiveActionOptions {
  size?: () => Promise<Size>;
  sleep?: (timeMs: number) => Promise<void>;
  includeSwipe?: boolean;
  includePinch?: boolean;
  systemActions?: SystemInputActionOptions;
}

function defineSystemInputAction(
  config: SystemInputActionConfig,
  call: () => Promise<void>,
): DeviceAction<undefined, void> {
  return defineAction<undefined, undefined, void>({
    name: config.name,
    supportedBySystemOne: config.supportedBySystemOne,
    description: config.description,
    interfaceAlias: config.interfaceAlias,
    delayBeforeRunner: config.delayBeforeRunner,
    delayAfterRunner: config.delayAfterRunner,
    call,
  });
}

export function defineActionsFromInputPrimitives(
  input: InputPrimitives,
  options: InputPrimitiveActionOptions = {},
): DeviceAction<any>[] {
  const actions: Array<DeviceAction<any> | undefined> = [];
  const { pointer, keyboard, scroll, touch, system } = input;

  if (pointer) {
    actions.push(defineActionTap(pointer.tap));
    if (pointer.doubleClick) {
      actions.push(defineActionDoubleClick(pointer.doubleClick));
    }
    if (pointer.rightClick) {
      actions.push(defineActionRightClick(pointer.rightClick));
    }
    if (pointer.middleClick) {
      actions.push(defineActionMiddleClick(pointer.middleClick));
    }
    if (pointer.hover) {
      actions.push(defineActionHover(pointer.hover));
    }
    if (pointer.dragAndDrop) {
      actions.push(defineActionDragAndDrop(pointer.dragAndDrop));
    }
    if (pointer.longPress) {
      actions.push(defineActionLongPress(pointer.longPress));
    }
  }

  if (keyboard) {
    actions.push(
      defineActionInput(keyboard),
      defineActionClearInput(keyboard.clearInput),
      defineActionKeyboardPress(keyboard.keyboardPress),
      defineActionCursorMove({ keyboard, sleep: options.sleep }),
    );
  }

  if (scroll) {
    actions.push(defineActionScroll(scroll.scroll));
  }

  const swipeConfig = resolveSwipeInputPrimitive({ pointer, touch });
  if (swipeConfig && options.size && options.includeSwipe !== false) {
    actions.push(defineActionSwipe({ ...swipeConfig, size: options.size }));
  }

  if (touch?.pinch && options.size && options.includePinch !== false) {
    actions.push(defineActionPinch({ pinch: touch.pinch, size: options.size }));
  }

  if (system) {
    const systemActions = options.systemActions ?? defaultSystemInputActions;
    if (system.backButton && systemActions.backButton) {
      actions.push(
        defineSystemInputAction(systemActions.backButton, system.backButton),
      );
    }
    if (system.homeButton && systemActions.homeButton) {
      actions.push(
        defineSystemInputAction(systemActions.homeButton, system.homeButton),
      );
    }
    if (system.recentAppsButton && systemActions.recentAppsButton) {
      actions.push(
        defineSystemInputAction(
          systemActions.recentAppsButton,
          system.recentAppsButton,
        ),
      );
    }
  }

  return actions.filter((action): action is DeviceAction<any> =>
    Boolean(action),
  );
}

export function createDefaultMobileActions(
  context: MobileInputActionContext,
): DeviceAction<any>[] {
  return defineActionsFromInputPrimitives(context.input, {
    size: context.size,
    sleep: context.sleep,
    systemActions: context.systemActions,
  });
}

// Sleep
export const ActionSleepParamSchema = z.object({
  timeMs: z
    .number()
    .default(1000)
    .optional()
    .describe('Sleep duration in milliseconds, defaults to 1000ms (1 second)'),
});

export type ActionSleepParam = {
  timeMs?: number;
};

export const defineActionSleep = (
  abortSignal?: AbortSignal,
): DeviceAction<ActionSleepParam> => {
  return defineAction<typeof ActionSleepParamSchema, ActionSleepParam>({
    name: 'Sleep',
    description:
      'Wait for a specified duration before continuing. Defaults to 1 second (1000ms) if not specified.',
    paramSchema: ActionSleepParamSchema,
    sample: {
      timeMs: 2000,
    },
    call: async (param, context) => {
      const signal = abortSignal ?? context?.signal;
      const duration = param?.timeMs ?? 1000;
      getDebug('device:common-action')(`Sleeping for ${duration}ms`);
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort);
          resolve();
        }, duration);
        signal?.addEventListener('abort', abort, { once: true });
      });
    },
  });
};

export type { DeviceAction } from '../types';
export type { ActionScrollParam, LocateResultElement, Size } from '../types';
export { getMidsceneLocationSchema } from '../common';
export { z };
export {
  inputStrategies,
  type InputStrategy,
  type ResolvedTextInputOptions,
  type SequentialTextInputHandlers,
  type TextInputOptions,
  resolveInputStrategy,
  resolveTextInputOptions,
  sendTextSequentially,
  shouldInputSequentially,
} from './input-strategy';
export type {
  AndroidDeviceOpt,
  AndroidDeviceInputOpt,
  IOSDeviceOpt,
  IOSDeviceInputOpt,
  HarmonyDeviceOpt,
  HarmonyDeviceInputOpt,
} from './device-options';

export { resolveDefaultMobileScroll } from './mobile-scroll';

export * from './input-primitive-map';

export const defaultSystemInputActions = {
  backButton: {
    name: 'BackButton',
    supportedBySystemOne: true,
    description: 'Trigger the system "back" operation on the device',
  },
  homeButton: {
    name: 'HomeButton',
    supportedBySystemOne: true,
    description: 'Go to the home screen of the device',
  },
  recentAppsButton: {
    name: 'RecentAppsButton',
    supportedBySystemOne: true,
    description: 'Open the recent apps view of the device',
  },
};
