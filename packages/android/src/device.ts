import assert from 'node:assert';
import { execFile } from 'node:child_process';
import fs, { unlink } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  type ActionScrollParam,
  type DeviceAction,
  type ExecutorContext,
  type InterfaceType,
  type LocateResultElement,
  type Point,
  type Size,
  type UITreeSnapshot,
  getMidsceneDistanceSchema,
  getMidsceneLocationSchema,
  z,
} from '@midscene/core';
import {
  type AbstractInterface,
  type AndroidDeviceInputOpt,
  type AndroidDeviceOpt,
  type DeviceFrameSource,
  type MobileInputPrimitives,
  type PointerPoint,
  type ResolvedTextInputOptions,
  createDefaultMobileActions,
  defineAction,
  resolveDefaultMobileScroll,
  resolveTextInputOptions,
  sendTextSequentially,
  shouldInputSequentially,
} from '@midscene/core/device';
import { getTmpFile, sleep } from '@midscene/core/utils';
import {
  MIDSCENE_ANDROID_IME_STRATEGY,
  MIDSCENE_ANDROID_SCREENSHOT_STRATEGY,
  globalConfigManager,
} from '@midscene/shared/env';
import type { ElementInfo } from '@midscene/shared/extractor';
import {
  constrainBase64ImageToMaxSize,
  createImgBase64ByFormat,
  validateScreenshotBuffer,
} from '@midscene/shared/img';
import { getDebug } from '@midscene/shared/logger';
import { normalizeForComparison, repeat } from '@midscene/shared/utils';

import type { ADB } from 'appium-adb';
import { createAndroidAdb } from './adb';
import {
  buildRunAdbShellPlanningFeedback,
  runAdbShellStdoutOrThrow,
} from './adb-shell';
import { resolveExternalResourcePath } from './resource-path';
import {
  type DevicePhysicalInfo,
  ScrcpyDeviceAdapter,
  type ScrcpyStatus,
  formatScrcpyFreshFrameFailure,
} from './scrcpy-device-adapter';
import {
  type RawKeyframe,
  isScrcpyFreshFrameUnavailableError,
} from './scrcpy-manager';
import { captureAndroidUITree } from './ui-tree-capture';
import { createVisualActionRegistry } from './visual-action-registry';

// Re-export AndroidDeviceOpt and AndroidDeviceInputOpt for backward compatibility
export type {
  AndroidDeviceOpt,
  AndroidDeviceInputOpt,
} from '@midscene/core/device';

// only for Android, because it's impossible to scroll to the bottom, so we need to set a default scroll times
const defaultScrollUntilTimes = 10;
const defaultFastScrollDuration = 100;
const defaultNormalScrollDuration = 1000;

const IME_STRATEGY_ALWAYS_YADB = 'always-yadb' as const;
// These IMEs can retain injected Latin keys as uncommitted composition.
// Match exact packages and dot/underscore suffixes for OEM variants only.
const COMPOSING_IME_PACKAGE_PREFIXES = [
  'com.tencent.wetype',
  'com.tencent.qqpinyin',
  'com.sohu.inputmethod.sogou',
  'com.baidu.input',
  'com.iflytek.inputmethod',
];

const IME_STRATEGY_YADB_FOR_NON_ASCII = 'yadb-for-non-ascii' as const;
const androidTextClearKeyRepeatCount = 100;
const androidClearInputKeyCodes = {
  backwardDelete: 67,
  forwardDelete: 112,
  moveEnd: 123,
} as const;
const SCREENSHOT_STRATEGY_ALWAYS_YADB = 'always-yadb' as const;
const SCREENSHOT_STRATEGY_AUTO = 'auto' as const;
type ScrollDirection = 'up' | 'down' | 'left' | 'right';

type PullGestureParam = {
  direction: 'up' | 'down';
  distance?: number;
  duration?: number;
  locate?: LocateResultElement;
};

type AndroidVisualActions = {
  tap: MobileInputPrimitives['pointer']['tap'];
  doubleClick: MobileInputPrimitives['pointer']['doubleClick'];
  longPress: MobileInputPrimitives['pointer']['longPress'];
  dragAndDrop: MobileInputPrimitives['pointer']['dragAndDrop'];
  keyboardPress: MobileInputPrimitives['keyboard']['keyboardPress'];
  typeText: MobileInputPrimitives['keyboard']['typeText'];
  clearInput: MobileInputPrimitives['keyboard']['clearInput'];
  cursorMove: NonNullable<MobileInputPrimitives['keyboard']['cursorMove']>;
  swipe: MobileInputPrimitives['touch']['swipe'];
  pinch: NonNullable<MobileInputPrimitives['touch']['pinch']>;
  actionScroll: NonNullable<MobileInputPrimitives['scroll']>['scroll'];
  back: () => Promise<void>;
  home: () => Promise<void>;
  recentApps: () => Promise<void>;
  pullGesture: (param: PullGestureParam) => Promise<void>;
  launch: (uri: string) => Promise<AndroidDevice>;
  terminate: (uri: string) => Promise<void>;
  runAdbShell: (
    param: RunAdbShellParam,
    context?: ExecutorContext,
  ) => Promise<string>;
  execYadb: (keyboardContent: string) => Promise<void>;
  scrollUntilTop: (startPoint?: Point) => Promise<void>;
  scrollUntilBottom: (startPoint?: Point) => Promise<void>;
  scrollUntilLeft: (startPoint?: Point) => Promise<void>;
  scrollUntilRight: (startPoint?: Point) => Promise<void>;
  scrollUp: (distance?: number, startPoint?: Point) => Promise<void>;
  scrollDown: (distance?: number, startPoint?: Point) => Promise<void>;
  scrollLeft: (distance?: number, startPoint?: Point) => Promise<void>;
  scrollRight: (distance?: number, startPoint?: Point) => Promise<void>;
  scroll: (
    deltaX: number,
    deltaY: number,
    duration?: number,
    warnOnClamp?: boolean,
    direction?: ScrollDirection,
  ) => Promise<void>;
  pullDown: (
    startPoint?: Point,
    distance?: number,
    duration?: number,
  ) => Promise<void>;
  pullDrag: (
    from: PointerPoint,
    to: PointerPoint,
    duration: number,
  ) => Promise<void>;
  pullUp: (
    startPoint?: Point,
    distance?: number,
    duration?: number,
  ) => Promise<void>;
  hideKeyboard: (
    options?: AndroidDeviceInputOpt,
    timeoutMs?: number,
  ) => Promise<boolean>;
};

const debugDevice = getDebug('android:device');
const warnDevice = getDebug('android:device', { console: true });

function displayViewportForLogicalDisplay(
  displayDump: string,
  logicalDisplayId: number,
): string | null {
  for (const viewportMatch of displayDump.matchAll(
    /DisplayViewport\{([^}]*)\}/g,
  )) {
    const viewport = viewportMatch[1];
    const displayId = viewport.match(/\bdisplayId=(\d+)\b/)?.[1];
    if (Number(displayId) === logicalDisplayId) {
      return viewportMatch[0];
    }
  }

  return null;
}

function displayInfoLineForPhysicalDisplay(
  displayDump: string,
  physicalDisplayId: string,
): string | null {
  const lineRegex = new RegExp(
    `^.*uniqueId ["']local:${physicalDisplayId}["'].*$`,
    'm',
  );
  return displayDump.match(lineRegex)?.[0] ?? null;
}

function physicalDisplayIdForLogicalDisplay(
  displayDump: string,
  logicalDisplayId: number,
): string | null {
  const viewport = displayViewportForLogicalDisplay(
    displayDump,
    logicalDisplayId,
  );
  if (viewport) {
    const physicalId = viewport.match(/\buniqueId=['"]local:(\d+)['"]/)?.[1];
    if (physicalId) return physicalId;
  }

  const lines = displayDump.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const displayId = lines[index].match(/^\s*mDisplayId=(\d+)\b/)?.[1];
    if (Number(displayId) !== logicalDisplayId) continue;

    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      if (/^\s*mDisplayId=\d+\b/.test(lines[cursor])) break;
      const physicalId = lines[cursor].match(
        /mBaseDisplayInfo=.*\buniqueId "local:(\d+)"/,
      )?.[1];
      if (physicalId) return physicalId;
    }
  }

  return null;
}

/**
 * Escape text for safe use in shell single-quoted strings.
 * In single quotes, all characters are literal except ' itself.
 * Newlines (0x0A) are converted to literal \n for safe transport;
 * yadb interprets \n back to a real newline.
 */
export function escapeForShell(text: string): string {
  return text
    .replace(/'/g, "'\\''") // End quote, escaped quote, start quote: ' → '\''
    .replace(/\n/g, '\\n'); // 0x0A → literal \n (yadb interprets back to newline)
}

/**
 * Escape a string for safe use as a single argument in `adb shell input text`.
 * Wraps the value in single quotes so the device shell (/system/bin/sh) does
 * not interpret spaces, &, ;, |, $, `, etc. as shell metacharacters. Internal
 * single quotes are escaped via the '\'' sequence (end quote, literal quote,
 * start quote).
 *
 * Unlike the old `%s` convention, this properly protects ALL shell-special
 * characters, not just spaces. Critical for WiFi passwords and similar inputs
 * that may contain `&`, `;`, `'`, etc.
 */
function shellEscapeArg(text: string): string {
  const escaped = text.replace(/'/g, "'\\''");
  return `'${escaped}'`;
}

export class AndroidDevice implements AbstractInterface {
  private deviceId: string;
  private yadbPushed = false;
  private devicePixelRatio = 1;
  private devicePixelRatioInitialized = false;
  private adb: ADB | null = null;
  private connectingAdb: Promise<ADB> | null = null;
  private destroyed = false;
  private description: string | undefined;
  private customActions?: DeviceAction<any>[];
  private cachedScreenSize: {
    override: string;
    physical: string;
    orientation: number;
    isCurrentOrientation?: boolean;
  } | null = null;
  private cachedOrientation: number | null = null;
  private cachedPhysicalDisplayId: string | null | undefined = undefined;
  private scrcpyAdapter: ScrcpyDeviceAdapter | null = null;
  /**
   * Continuous frame-source capability for UI observation, sourced from the
   * scrcpy video stream. Only wired up when scrcpy is opt-in enabled (mirrors
   * iOS WDA MJPEG); otherwise left undefined so observers fall back to
   * sequential screenshots.
   */
  openFrameSource?: AbstractInterface['openFrameSource'];
  private appNameMapping: Record<string, string> = {};
  private cachedAdjustScale: { x: number; y: number } | null = null;
  private takeScreenshotFailCount = 0;
  private static readonly TAKE_SCREENSHOT_FAIL_THRESHOLD = 3;
  private static readonly DEFAULT_MIN_SCREENSHOT_BUFFER_SIZE = 1024;
  interfaceType: InterfaceType = 'android';
  uri: string | undefined;
  options?: AndroidDeviceOpt;

  private readonly visualActions =
    createVisualActionRegistry<AndroidVisualActions>(
      {
        tap: (point) => this.tapPoint(point),
        doubleClick: (point) => this.doubleTapPoint(point),
        longPress: (point, opts) => this.longPressPoint(point, opts?.duration),
        dragAndDrop: (from, to) => this.dragPoint(from, to),
        keyboardPress: (keyName) => this.pressKey(keyName),
        typeText: async (value, opts) => {
          const resolvedInputOptions = resolveTextInputOptions(
            opts,
            this.options,
          );
          const target = opts?.target as ElementInfo | undefined;
          if (target && opts?.replace !== false) {
            await this.clearInputRaw(target);
          } else if (target) {
            await this.tapPoint({ x: target.center[0], y: target.center[1] });
          }

          if (opts?.focusOnly) {
            return;
          }

          await this.typeText(value, opts, resolvedInputOptions);
        },
        clearInput: (target) =>
          this.clearInputRaw(target as ElementInfo | undefined),
        cursorMove: async (direction, times = 1) => {
          const arrowKey = direction === 'left' ? 'ArrowLeft' : 'ArrowRight';
          for (let index = 0; index < times; index++) {
            await this.pressKey(arrowKey);
          }
        },
        swipe: async (start, end, opts) => {
          const duration = opts?.duration ?? 300;
          const repeatCount = opts?.repeat ?? 1;
          for (let index = 0; index < repeatCount; index++) {
            await this.dragPoint(start, end, duration);
          }
        },
        pinch: async (center, opts) => {
          // yadb only injects gestures into the default display, so a non-default
          // display would silently land the pinch on the main screen. Fail fast
          // instead of misleading the caller.
          if (
            typeof this.options?.displayId === 'number' &&
            this.options.displayId !== 0
          ) {
            throw new Error(
              `Pinch is not supported on a non-default display (displayId=${this.options.displayId}). The underlying yadb tool only injects gestures into the default display.`,
            );
          }
          const { x: adjCenterX, y: adjCenterY } = await this.adjustCoordinates(
            Math.round(center.x),
            Math.round(center.y),
          );
          const ratio =
            adjCenterX !== 0 && center.x !== 0 ? adjCenterX / center.x : 1;
          const adjStartDist = Math.round(opts.startDistance * ratio);
          const adjEndDist = Math.round(opts.endDistance * ratio);
          await this.ensureYadb();
          const adb = await this.getAdb();
          await adb.shell(
            // Note: do not append getDisplayArg() here. `app_process` is the ART
            // runtime launcher and does not accept the `-d <displayId>` flag the
            // way `input`/`dumpsys` do; passing it makes the VM fail to start.
            `app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -pinch ${adjCenterX} ${adjCenterY} ${adjStartDist} ${adjEndDist} ${opts.duration}`,
          );
        },
        actionScroll: (param, opts) => this.performActionScroll(param, opts),
        back: () => this.backRaw(),
        home: () => this.homeRaw(),
        recentApps: () => this.recentAppsRaw(),
        pullGesture: (param) => this.performPullGesture(param),
        launch: (uri) => this.launchRaw(uri),
        terminate: (uri) => this.terminateRaw(uri),
        runAdbShell: (param, context) => this.runAdbShellRaw(param, context),
        execYadb: (keyboardContent) => this.execYadbRaw(keyboardContent),
        scrollUntilTop: (startPoint) => this.scrollUntilTopRaw(startPoint),
        scrollUntilBottom: (startPoint) =>
          this.scrollUntilBottomRaw(startPoint),
        scrollUntilLeft: (startPoint) => this.scrollUntilLeftRaw(startPoint),
        scrollUntilRight: (startPoint) => this.scrollUntilRightRaw(startPoint),
        scrollUp: (distance, startPoint) =>
          this.scrollUpRaw(distance, startPoint),
        scrollDown: (distance, startPoint) =>
          this.scrollDownRaw(distance, startPoint),
        scrollLeft: (distance, startPoint) =>
          this.scrollLeftRaw(distance, startPoint),
        scrollRight: (distance, startPoint) =>
          this.scrollRightRaw(distance, startPoint),
        scroll: (deltaX, deltaY, duration, warnOnClamp, direction) =>
          this.scrollRaw(deltaX, deltaY, duration, warnOnClamp, direction),
        pullDown: (startPoint, distance, duration) =>
          this.pullDownRaw(startPoint, distance, duration),
        pullDrag: (from, to, duration) => this.pullDragRaw(from, to, duration),
        pullUp: (startPoint, distance, duration) =>
          this.pullUpRaw(startPoint, distance, duration),
        hideKeyboard: (options, timeoutMs) =>
          this.hideKeyboardRaw(options, timeoutMs),
      },
      async () => {
        await this.scrcpyAdapter?.markActionBarrier();
      },
    );

  readonly inputPrimitives: MobileInputPrimitives = {
    pointer: {
      tap: this.visualActions.tap,
      doubleClick: this.visualActions.doubleClick,
      longPress: this.visualActions.longPress,
      dragAndDrop: this.visualActions.dragAndDrop,
    },
    keyboard: {
      keyboardPress: this.visualActions.keyboardPress,
      typeText: this.visualActions.typeText,
      clearInput: this.visualActions.clearInput,
      cursorMove: this.visualActions.cursorMove,
    },
    touch: {
      swipe: this.visualActions.swipe,
      pinch: this.visualActions.pinch,
    },
    scroll: {
      scroll: this.visualActions.actionScroll,
    },
    system: {
      backButton: this.visualActions.back,
      homeButton: this.visualActions.home,
      recentAppsButton: this.visualActions.recentApps,
    },
  };

  actionSpace(): DeviceAction<any>[] {
    const mobileActionContext = {
      input: this.inputPrimitives,
      size: () => this.size(),
      sleep: async (timeMs: number) => {
        await sleep(timeMs);
      },
      getDefaultAutoDismissKeyboard: () => this.options?.autoDismissKeyboard,
      systemActions: {
        backButton: {
          name: 'AndroidBackButton',
          supportedBySystemOne: true,
          description: 'Trigger the system "back" operation on Android devices',
        },
        homeButton: {
          name: 'AndroidHomeButton',
          supportedBySystemOne: true,
          description: 'Trigger the system "home" operation on Android devices',
        },
        recentAppsButton: {
          name: 'AndroidRecentAppsButton',
          supportedBySystemOne: true,
          description:
            'Trigger the system "recent apps" operation on Android devices',
        },
      },
    };
    const defaultActions = [
      ...createDefaultMobileActions(mobileActionContext),
      defineAction<
        z.ZodObject<{
          direction: z.ZodEnum<['up', 'down']>;
          distance: z.ZodOptional<z.ZodNumber>;
          duration: z.ZodOptional<z.ZodNumber>;
          locate: z.ZodOptional<ReturnType<typeof getMidsceneLocationSchema>>;
        }>,
        {
          direction: 'up' | 'down';
          distance?: number;
          duration?: number;
          locate?: LocateResultElement;
        }
      >({
        name: 'PullGesture',
        description: 'Trigger pull down to refresh or pull up actions',
        paramSchema: z.object({
          direction: z.enum(['up', 'down']).describe('The direction to pull'),
          distance: getMidsceneDistanceSchema()
            .optional()
            .describe('The distance to pull (in pixels)'),
          duration: z
            .number()
            .optional()
            .describe('The duration of the pull (in milliseconds)'),
          locate: getMidsceneLocationSchema()
            .optional()
            .describe('The element to start the pull from (optional)'),
        }),
        sample: {
          direction: 'down',
          locate: { prompt: 'the center of the content list area' },
        },
        call: async (param) => {
          if (!param || !param.direction) {
            throw new Error('PullGesture requires a direction parameter');
          }
          await this.visualActions.pullGesture(param);
        },
      }),
    ];

    const platformActions = createPlatformActions(this.visualActions);
    let platformSpecificActions = Object.values(platformActions);

    if (this.options?.exposeRunAdbShellAction === false) {
      platformSpecificActions = platformSpecificActions.filter(
        (action) => action !== platformActions.RunAdbShell,
      );
    }

    const customActions = this.customActions || [];
    return [...defaultActions, ...platformSpecificActions, ...customActions];
  }

  private async performPullGesture(param: PullGestureParam): Promise<void> {
    const element = param.locate;
    const startPoint = element
      ? { left: element.center[0], top: element.center[1] }
      : undefined;

    if (param.direction === 'down') {
      await this.pullDownRaw(startPoint, param.distance, param.duration);
    } else if (param.direction === 'up') {
      await this.pullUpRaw(startPoint, param.distance, param.duration);
    } else {
      throw new Error(`Unknown pull direction: ${param.direction}`);
    }
  }

  private async performActionScroll(
    param: ActionScrollParam,
    opts?: { skipDefaultWait?: boolean },
  ): Promise<void> {
    const element = param.locate;
    const startingPoint = element
      ? {
          left: element.center[0],
          top: element.center[1],
        }
      : undefined;
    const scrollToEventName = param?.scrollType;
    if (scrollToEventName === 'scrollToTop') {
      await this.scrollUntilTopRaw(startingPoint);
    } else if (scrollToEventName === 'scrollToBottom') {
      await this.scrollUntilBottomRaw(startingPoint);
    } else if (scrollToEventName === 'scrollToRight') {
      await this.scrollUntilRightRaw(startingPoint);
    } else if (scrollToEventName === 'scrollToLeft') {
      await this.scrollUntilLeftRaw(startingPoint);
    } else if (scrollToEventName === 'singleAction' || !scrollToEventName) {
      if (param?.direction === 'down' || !param || !param.direction) {
        await this.scrollDownRaw(param?.distance || undefined, startingPoint);
      } else if (param.direction === 'up') {
        await this.scrollUpRaw(param.distance || undefined, startingPoint);
      } else if (param.direction === 'left') {
        await this.scrollLeftRaw(param.distance || undefined, startingPoint);
      } else if (param.direction === 'right') {
        await this.scrollRightRaw(param.distance || undefined, startingPoint);
      } else {
        throw new Error(`Unknown scroll direction: ${param.direction}`);
      }
      if (!opts?.skipDefaultWait) await sleep(500);
    } else {
      throw new Error(
        `Unknown scroll event type: ${scrollToEventName}, param: ${JSON.stringify(
          param,
        )}`,
      );
    }
  }

  private async runAdbShellRaw(
    param: RunAdbShellParam,
    context?: ExecutorContext,
  ): Promise<string> {
    const adb = await this.getAdb();
    const stdout = await runAdbShellStdoutOrThrow(
      adb,
      param.command,
      param.timeout === undefined ? undefined : { timeout: param.timeout },
    );
    const planningFeedback = buildRunAdbShellPlanningFeedback({
      command: param.command,
      stdout,
    });
    if (planningFeedback && context?.task) {
      context.task.planningFeedback = planningFeedback;
    }
    return stdout;
  }

  constructor(deviceId: string, options?: AndroidDeviceOpt) {
    assert(deviceId, 'deviceId is required for AndroidDevice');

    this.deviceId = deviceId;
    this.options = options;
    this.customActions = options?.customActions;

    // Opt-in (default off): only expose the scrcpy frame-source capability
    // when scrcpy screenshots are explicitly enabled. When off, UI observers
    // fall back to sequential screenshotBase64() capture.
    if (options?.scrcpyConfig?.enabled) {
      this.openFrameSource = () => this.openScrcpyFrameSource();
    }
  }

  describe(): string {
    return this.description || `DeviceId: ${this.deviceId}`;
  }

  public async connect(): Promise<ADB> {
    const adb = await this.getAdb();

    // Initialize scrcpy connection (if enabled). A transient failure falls back
    // to ADB while preserving the ability to retry on the same device instance.
    const adapter = this.getScrcpyAdapter();
    if (adapter.isEnabled()) {
      try {
        const deviceInfo = await this.getDevicePhysicalInfo();
        await adapter.initialize(deviceInfo);
        console.log(
          `[midscene] Using scrcpy for screenshots (device: ${this.deviceId})`,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        warnDevice(
          `[midscene] Scrcpy unavailable, using ADB fallback (device: ${this.deviceId}): ${msg}. Call retryScrcpy() to retry immediately.`,
        );
      }
    }

    return adb;
  }

  public async getAdb(): Promise<ADB> {
    if (this.destroyed) {
      throw new Error(
        `AndroidDevice ${this.deviceId} has been destroyed and cannot execute ADB commands`,
      );
    }

    // if already has ADB instance, return it
    if (this.adb) {
      return this.createAdbProxy(this.adb);
    }

    // If already connecting, wait for connection to complete
    if (this.connectingAdb) {
      return this.connectingAdb.then((adb) => this.createAdbProxy(adb));
    }

    // Create new connection Promise
    this.connectingAdb = (async () => {
      let error: Error | null = null;
      debugDevice(`Initializing ADB with device ID: ${this.deviceId}`);
      try {
        this.adb = await createAndroidAdb({
          adbExecTimeout: 60000,
          deviceId: this.deviceId,
          deviceOptions: this.options,
        });

        const size = await this.getScreenSize();
        this.description = `
DeviceId: ${this.deviceId}
ScreenSize:
${Object.keys(size)
  .filter((key) => size[key as keyof typeof size])
  .map(
    (key) =>
      `  ${key} size: ${size[key as keyof typeof size]}${key === 'override' && size[key as keyof typeof size] ? ' ✅' : ''}`,
  )
  .join('\n')}
`;
        debugDevice('ADB initialized successfully', this.description);
        return this.adb;
      } catch (e) {
        debugDevice(`Failed to initialize ADB: ${e}`);
        error = new Error(`Unable to connect to device ${this.deviceId}: ${e}`);
      } finally {
        this.connectingAdb = null;
      }

      if (error) {
        throw error;
      }

      throw new Error('ADB initialization failed unexpectedly');
    })();

    return this.connectingAdb;
  }

  private createAdbProxy(adb: ADB): ADB {
    // create ADB proxy object, intercept all method calls
    return new Proxy(adb, {
      get: (target, prop) => {
        const originalMethod = target[prop as keyof typeof target];

        // if the property is not a function, return the original value
        if (typeof originalMethod !== 'function') {
          return originalMethod;
        }

        // return the proxied method
        return async (...args: any[]) => {
          try {
            debugDevice(`adb ${String(prop)} ${args.join(' ')}`);
            const result = await (
              originalMethod as (...args: any[]) => any
            ).apply(target, args);
            debugDevice(`adb ${String(prop)} ${args.join(' ')} end`);
            return result;
          } catch (error: any) {
            const methodName = String(prop);
            const deviceId = this.deviceId;
            const adbExecutable = target.executable.path;
            debugDevice(
              `ADB error with device ${deviceId} when calling ${methodName} (ADB executable: ${adbExecutable}): ${error}`,
            );

            // throw the error again
            throw new Error(
              `ADB error with device ${deviceId} when calling ${methodName} (ADB executable: ${adbExecutable}), please check https://www.midscenejs.com/platforms/android#faq : ${error.message}`,
              {
                cause: error,
              },
            );
          }
        };
      },
    });
  }

  /** Current scrcpy configuration, connection, and recovery state. */
  public getScrcpyStatus(): ScrcpyStatus {
    return this.getScrcpyAdapter().getStatus();
  }

  /** Retry scrcpy initialization without recreating the AndroidDevice. */
  public async retryScrcpy(): Promise<ScrcpyStatus> {
    const adapter = this.getScrcpyAdapter();
    if (!adapter.getStatus().enabled) {
      throw new Error('scrcpy is disabled in AndroidDevice options');
    }

    const deviceInfo = await this.getDevicePhysicalInfo();
    await adapter.initialize(deviceInfo);
    return adapter.getStatus();
  }

  /**
   * Get or create the scrcpy adapter (lazy initialization)
   */
  private getScrcpyAdapter(): ScrcpyDeviceAdapter {
    if (!this.scrcpyAdapter) {
      this.scrcpyAdapter = new ScrcpyDeviceAdapter(
        this.deviceId,
        this.options?.scrcpyConfig,
        () => this.getAdb(),
      );
    }
    return this.scrcpyAdapter;
  }

  /**
   * Continuous frame source backed by the scrcpy video stream.
   *
   * Decoding H.264 to JPEG costs an ffmpeg process per frame (~100ms measured
   * on-device), so `latest()` hands out RAW keyframe handles (near-zero cost —
   * the stream is already flowing) and `decode()` pays the ffmpeg cost only
   * for the frames the observer actually sampled, at the end of the window.
   * Subscribing also keeps the scrcpy connection alive (each incoming frame
   * resets the idle timer) for the whole observation window.
   *
   * Opt-in: only wired up as the `openFrameSource` capability (in the
   * constructor) when `scrcpyConfig.enabled` is set. Throws if the stream is
   * unavailable; observers fall back to sequential `screenshotBase64()`.
   */
  private async openScrcpyFrameSource(): Promise<DeviceFrameSource> {
    const adapter = this.getScrcpyAdapter();
    if (!adapter.isEnabled()) {
      throw new Error('scrcpy is not available for frame observation');
    }
    const deviceInfo = await this.getDevicePhysicalInfo();

    const unsubscribe = await adapter.subscribeKeyframes(deviceInfo, () => {});

    return {
      latest: () => {
        const latest = adapter.getLatestRawKeyframe();
        return latest ? { ref: latest, capturedAt: latest.capturedAt } : null;
      },
      decode: async (refs) => {
        const images: string[] = [];
        for (const frameRef of refs) {
          images.push(
            await adapter.decodeRawKeyframeToJpegBase64(
              frameRef.ref as RawKeyframe,
            ),
          );
        }
        debugDevice(`frame source decoded ${images.length} raw keyframes`);
        return images;
      },
      stop: () => {
        unsubscribe();
      },
    };
  }

  /**
   * Get device physical info needed by scrcpy adapter
   */
  private async getDevicePhysicalInfo(): Promise<DevicePhysicalInfo> {
    await this.initializeDevicePixelRatio();
    const screenSize = await this.getScreenSize();
    const sizeStr = screenSize.override || screenSize.physical;
    const match = sizeStr.match(/(\d{1,5})x(\d{1,5})/);
    if (!match) {
      throw new Error(`Unable to parse screen size: ${sizeStr}`);
    }
    return {
      physicalWidth: Number.parseInt(match[1], 10),
      physicalHeight: Number.parseInt(match[2], 10),
      dpr: this.devicePixelRatio,
      orientation: screenSize.orientation,
      isCurrentOrientation: screenSize.isCurrentOrientation,
    };
  }

  /**
   * Set the app name to package name mapping
   */
  public setAppNameMapping(mapping: Record<string, string>): void {
    this.appNameMapping = mapping;
  }

  /**
   * Resolve app name to package name using the mapping
   * Comparison is case-insensitive and ignores spaces, dashes, and underscores.
   * Keys in appNameMapping are pre-normalized, so we only need to normalize the input.
   * @param appName The app name to resolve
   */
  private resolvePackageName(appName: string): string | undefined {
    const normalizedAppName = normalizeForComparison(appName);
    return this.appNameMapping[normalizedAppName];
  }

  public async launch(uri: string): Promise<AndroidDevice> {
    return this.visualActions.launch(uri);
  }

  private async launchRaw(uri: string): Promise<AndroidDevice> {
    const adb = await this.getAdb();

    this.uri = uri;

    try {
      debugDevice(`Launching app: ${uri}`);
      if (
        uri.startsWith('http://') ||
        uri.startsWith('https://') ||
        uri.includes('://')
      ) {
        // If it's a URI with scheme
        await adb.startUri(uri);
      } else if (uri.includes('/')) {
        // If it's in format like 'com.android/settings.Settings'
        const [appPackage, appActivity] = uri.split('/');
        await adb.startApp({
          pkg: appPackage,
          activity: appActivity,
        });
      } else {
        // Assume it's just a package name or app name
        // Auto-resolve friendly app name to package name if mapping exists
        const resolvedUri = this.resolvePackageName(uri) ?? uri;
        await adb.activateApp(resolvedUri);
      }
      debugDevice(`Successfully launched: ${uri}`);
    } catch (error: any) {
      debugDevice(`Error launching ${uri}: ${error}`);
      throw new Error(`Failed to launch ${uri}: ${error.message}`, {
        cause: error,
      });
    }

    return this;
  }

  /**
   * Terminate (force-stop) an Android app by package name.
   * Supports app name resolution via setAppNameMapping.
   * If uri contains "/" (e.g. com.example.app/.MainActivity), only the package part is used.
   */
  public async terminate(uri: string): Promise<void> {
    await this.visualActions.terminate(uri);
  }

  private async terminateRaw(uri: string): Promise<void> {
    const packagePart = uri.includes('/') ? uri.split('/')[0] : uri;
    const resolved = this.resolvePackageName(packagePart) ?? packagePart;
    const adb = await this.getAdb();
    try {
      debugDevice(`Terminating app: ${resolved}`);
      await adb.shell(`am force-stop ${resolved}`);
      debugDevice(`Successfully terminated: ${resolved}`);
    } catch (error: any) {
      debugDevice(`Error terminating ${resolved}: ${error}`);
      throw new Error(`Failed to terminate ${resolved}: ${error.message}`, {
        cause: error,
      });
    }
  }

  async execYadb(keyboardContent: string): Promise<void> {
    await this.visualActions.execYadb(keyboardContent);
  }

  private async execYadbRaw(keyboardContent: string): Promise<void> {
    this.warnYadbOnNonDefaultDisplay('keyboard input');
    await this.ensureYadb();

    const adb = await this.getAdb();

    await adb.shell(
      // `app_process` (ART launcher) does not accept the `-d <displayId>` flag.
      `app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -keyboard '${keyboardContent}'`,
    );
  }

  // @deprecated
  async getElementsInfo(): Promise<ElementInfo[]> {
    return [];
  }

  async getElementsNodeTree(): Promise<any> {
    // Simplified implementation, returns an empty node tree
    return {
      node: null,
      children: [],
    };
  }

  async getUITree(): Promise<UITreeSnapshot> {
    await this.initializeDevicePixelRatio();
    return captureAndroidUITree({
      adb: await this.getAdb(),
      devicePixelRatio: this.devicePixelRatio,
      displayId: this.options?.displayId,
      getDisplaySize: () => this.size(),
    });
  }

  async getScreenSize(): Promise<{
    override: string;
    physical: string;
    orientation: number; // 0=portrait, 1=landscape, 2=reverse portrait, 3=reverse landscape
    isCurrentOrientation?: boolean; // true if dimensions are in current orientation, false if in native orientation
  }> {
    // Return cached value if not always fetching and cache exists
    const shouldCache = !(this.options?.alwaysRefreshScreenInfo ?? false);
    debugDevice(
      `getScreenSize: alwaysRefreshScreenInfo=${this.options?.alwaysRefreshScreenInfo}, shouldCache=${shouldCache}, hasCachedSize=${!!this.cachedScreenSize}`,
    );
    if (shouldCache && this.cachedScreenSize) {
      return this.cachedScreenSize;
    }

    const adb = await this.getAdb();

    // If we have an displayId, try to get size from display info
    if (typeof this.options?.displayId === 'number') {
      try {
        const stdout = await adb.shell('dumpsys display');

        if (this.options?.usePhysicalDisplayIdForDisplayLookup) {
          const physicalDisplayId = await this.resolvePhysicalDisplayId(stdout);
          if (physicalDisplayId) {
            const targetLine = displayInfoLineForPhysicalDisplay(
              stdout,
              physicalDisplayId,
            );

            if (targetLine) {
              // Extract real size and rotation from the found line
              const realMatch = targetLine.match(/real (\d+) x (\d+)/);
              const rotationMatch = targetLine.match(/rotation (\d+)/);

              if (realMatch && rotationMatch) {
                const width = Number(realMatch[1]);
                const height = Number(realMatch[2]);
                const rotation = Number(rotationMatch[1]);
                const sizeStr = `${width}x${height}`;

                debugDevice(
                  `Using display info for long ID ${physicalDisplayId}: ${sizeStr}, rotation: ${rotation}`,
                );

                const result = {
                  override: sizeStr,
                  physical: sizeStr,
                  orientation: rotation,
                  isCurrentOrientation: true, // "real" size from dumpsys display is in current orientation
                };

                // Cache the result if caching is enabled
                if (shouldCache) {
                  this.cachedScreenSize = result;
                }

                return result;
              }
            }
          }
        } else {
          const targetLine = displayViewportForLogicalDisplay(
            stdout,
            this.options.displayId,
          );
          if (targetLine) {
            const physicalFrameMatch = targetLine.match(
              /physicalFrame=Rect\(\d+, \d+ - (\d+), (\d+)\)/,
            );
            const orientationMatch = targetLine.match(/orientation=(\d+)/);
            if (physicalFrameMatch && orientationMatch) {
              const width = Number(physicalFrameMatch[1]);
              const height = Number(physicalFrameMatch[2]);
              const rotation = Number(orientationMatch[1]);
              const sizeStr = `${width}x${height}`;

              debugDevice(
                `Using display info for display ID ${this.options.displayId}: ${sizeStr}, rotation: ${rotation}`,
              );

              const result = {
                override: sizeStr,
                physical: sizeStr,
                orientation: rotation,
                isCurrentOrientation: true, // size from DisplayViewport is in current orientation
              };

              // Cache the result if caching is enabled
              if (shouldCache) {
                this.cachedScreenSize = result;
              }

              return result;
            }
          }
        }

        debugDevice(
          `Could not find display info for displayId ${this.options.displayId}`,
        );
      } catch (e) {
        debugDevice(
          `Failed to get size from display info for display ${this.options.displayId}: ${e}`,
        );
      }
    }

    // Fallback to wm size (global screen size)
    const stdout = await adb.shell(['wm', 'size']);
    const size = {
      override: '',
      physical: '',
    };

    // First try to get Override size
    const overrideSize = new RegExp(/Override size: ([^\r?\n]+)*/g).exec(
      stdout,
    );
    if (overrideSize && overrideSize.length >= 2 && overrideSize[1]) {
      debugDevice(`Using Override size: ${overrideSize[1].trim()}`);
      size.override = overrideSize[1].trim();
    }

    // If Override size doesn't exist, fallback to Physical size
    const physicalSize = new RegExp(/Physical size: ([^\r?\n]+)*/g).exec(
      stdout,
    );
    if (physicalSize && physicalSize.length >= 2) {
      debugDevice(`Using Physical size: ${physicalSize[1].trim()}`);
      size.physical = physicalSize[1].trim();
    }

    const orientation = await this.getDisplayOrientation();

    if (size.override || size.physical) {
      const result = { ...size, orientation, isCurrentOrientation: false }; // wm size is in native orientation

      // Cache the result if caching is enabled
      if (shouldCache) {
        this.cachedScreenSize = result;
      }

      return result;
    }

    throw new Error(`Failed to get screen size, output: ${stdout}`);
  }

  private async initializeDevicePixelRatio(): Promise<void> {
    if (this.devicePixelRatioInitialized) {
      return;
    }

    // Get device display density using custom method
    const densityNum = await this.getDisplayDensity();
    // Standard density is 160, calculate the ratio
    this.devicePixelRatio = Number(densityNum) / 160;
    debugDevice(`Initialized device pixel ratio: ${this.devicePixelRatio}`);

    this.devicePixelRatioInitialized = true;
  }

  async getDisplayDensity(): Promise<number> {
    const adb = await this.getAdb();

    // If we have an displayId, try to get density from display info
    if (typeof this.options?.displayId === 'number') {
      try {
        const stdout = await adb.shell('dumpsys display');
        if (this.options?.usePhysicalDisplayIdForDisplayLookup) {
          const physicalDisplayId = await this.resolvePhysicalDisplayId(stdout);
          if (physicalDisplayId) {
            const targetLine = displayInfoLineForPhysicalDisplay(
              stdout,
              physicalDisplayId,
            );

            if (targetLine) {
              const densityMatch = targetLine.match(/density (\d+)/);
              if (densityMatch) {
                const density = Number(densityMatch[1]);
                debugDevice(
                  `Using display density for physical ID ${physicalDisplayId}: ${density}`,
                );
                return density;
              }
            }
          }
        } else {
          const displayDeviceRegex = new RegExp(
            `DisplayDevice:[\\s\\S]*?mDisplayId=${this.options.displayId}[\\s\\S]*?DisplayInfo{[^}]*density (\\d+)`,
            'm',
          );
          const deviceBlockMatch = stdout.match(displayDeviceRegex);
          if (deviceBlockMatch) {
            const density = Number(deviceBlockMatch[1]);
            debugDevice(
              `Using display density for display ID ${this.options.displayId}: ${density}`,
            );
            return density;
          }
        }
      } catch (e) {
        debugDevice(`Failed to get density from display info: ${e}`);
      }
    }

    // Fallback to global screen density
    const density = await adb.getScreenDensity();
    return density ?? 160; // Default to standard Android density if null
  }

  async getDisplayOrientation(): Promise<number> {
    // Return cached value if not always fetching and cache exists
    const shouldCache = !(this.options?.alwaysRefreshScreenInfo ?? false);
    debugDevice(
      `getDisplayOrientation: alwaysRefreshScreenInfo=${this.options?.alwaysRefreshScreenInfo}, shouldCache=${shouldCache}, hasCachedOrientation=${this.cachedOrientation !== null}`,
    );
    if (shouldCache && this.cachedOrientation !== null) {
      return this.cachedOrientation;
    }

    const adb = await this.getAdb();
    let orientation = 0;

    try {
      const orientationStdout = await adb.shell(
        `dumpsys${this.getDisplayArg()} input | grep SurfaceOrientation`,
      );
      const orientationMatch = orientationStdout.match(
        /SurfaceOrientation:\s*(\d)/,
      );
      if (!orientationMatch) {
        throw new Error('Failed to get orientation from input');
      }

      orientation = Number(orientationMatch[1]);
      debugDevice(`Screen orientation: ${orientation}`);
    } catch (e) {
      debugDevice('Failed to get orientation from input, try display');
      try {
        const orientationStdout = await adb.shell(
          `dumpsys${this.getDisplayArg()} display | grep mCurrentOrientation`,
        );
        const orientationMatch = orientationStdout.match(
          /mCurrentOrientation=(\d)/,
        );
        if (!orientationMatch) {
          throw new Error('Failed to get orientation from display');
        }

        orientation = Number(orientationMatch[1]);
        debugDevice(`Screen orientation (fallback): ${orientation}`);
      } catch (e2) {
        orientation = 0;
        debugDevice('Failed to get orientation from display, default to 0');
      }
    }

    // Cache the result if caching is enabled
    if (shouldCache) {
      this.cachedOrientation = orientation;
    }

    return orientation;
  }

  /**
   * Get physical screen dimensions adjusted for current orientation.
   * Swaps width/height when the device is in landscape and the reported
   * dimensions do not already reflect the current orientation.
   */
  private async getOrientedPhysicalSize(): Promise<{
    width: number;
    height: number;
  }> {
    const info = await this.getDevicePhysicalInfo();
    const isLandscape = info.orientation === 1 || info.orientation === 3;
    const shouldSwap = info.isCurrentOrientation !== true && isLandscape;
    return {
      width: shouldSwap ? info.physicalHeight : info.physicalWidth,
      height: shouldSwap ? info.physicalWidth : info.physicalHeight,
    };
  }

  async size(): Promise<Size> {
    const physical = await this.getOrientedPhysicalSize();
    const scale = 1 / this.devicePixelRatio;

    return {
      width: Math.round(physical.width * scale),
      height: Math.round(physical.height * scale),
    };
  }

  /**
   * Compute and cache the coordinate adjustment scale by comparing
   * physical dimensions with logical dimensions from size().
   * Cached after first call; invalidated on destroy().
   */
  private async getAdjustScale(): Promise<{ x: number; y: number }> {
    const shouldCache = !(this.options?.alwaysRefreshScreenInfo ?? false);
    debugDevice(
      `getAdjustScale: alwaysRefreshScreenInfo=${this.options?.alwaysRefreshScreenInfo}, shouldCache=${shouldCache}, hasCachedScale=${!!this.cachedAdjustScale}`,
    );
    if (shouldCache && this.cachedAdjustScale) {
      return this.cachedAdjustScale;
    }

    const physical = await this.getOrientedPhysicalSize();
    const { width: logicalW, height: logicalH } = await this.size();
    const scale = {
      x: logicalW / physical.width,
      y: logicalH / physical.height,
    };

    if (shouldCache) {
      this.cachedAdjustScale = scale;
    }
    return scale;
  }

  /**
   * Convert logical coordinates (from AI) back to physical coordinates (for ADB).
   * The ratio is derived from size(), so overriding size() alone is sufficient.
   */
  private async adjustCoordinates(
    x: number,
    y: number,
  ): Promise<{ x: number; y: number }> {
    const scale = await this.getAdjustScale();
    return {
      x: Math.round(x / scale.x),
      y: Math.round(y / scale.y),
    };
  }

  /**
   * Calculate the end point for scroll operations based on start point, scroll delta, and screen boundaries.
   * This method ensures that scroll operations stay within screen bounds and maintain a minimum scroll distance
   * for effective scrolling gestures on Android devices.
   *
   * @param start - The starting point of the scroll gesture
   * @param deltaX - The horizontal scroll distance (positive = scroll right, negative = scroll left)
   * @param deltaY - The vertical scroll distance (positive = scroll down, negative = scroll up)
   * @param maxWidth - The maximum width boundary (screen width)
   * @param maxHeight - The maximum height boundary (screen height)
   * @returns The calculated end point for the scroll gesture
   */
  private calculateScrollEndPoint(
    start: { x: number; y: number },
    deltaX: number,
    deltaY: number,
    maxWidth: number,
    maxHeight: number,
  ): { x: number; y: number } {
    if (
      ![start.x, start.y, deltaX, deltaY, maxWidth, maxHeight].every(
        Number.isFinite,
      ) ||
      start.x < 0 ||
      start.x > maxWidth ||
      start.y < 0 ||
      start.y > maxHeight
    ) {
      throw new Error(
        'Scroll origin and distance must be finite and inside the viewport',
      );
    }

    if (deltaX === 0 && deltaY === 0) {
      throw new Error('Scroll distance is too small to move after rounding');
    }

    // Minimum scroll distance to ensure gesture is recognized by Android
    const minScrollDistance = 50;

    let actualScrollDistanceX = 0;
    let actualScrollDistanceY = 0;

    // Calculate horizontal scroll distance
    if (deltaX !== 0) {
      // Determine maximum available distance in the scroll direction
      const maxAvailableX = deltaX > 0 ? maxWidth - start.x : start.x;
      // Limit scroll distance to available space
      actualScrollDistanceX = Math.min(Math.abs(deltaX), maxAvailableX);
      // Ensure minimum scroll distance for gesture recognition
      const minScrollX = Math.min(minScrollDistance, actualScrollDistanceX);
      actualScrollDistanceX = Math.max(minScrollX, actualScrollDistanceX);
    }

    // Calculate vertical scroll distance
    if (deltaY !== 0) {
      // Determine maximum available distance in the scroll direction
      const maxAvailableY = deltaY > 0 ? maxHeight - start.y : start.y;
      // Limit scroll distance to available space
      actualScrollDistanceY = Math.min(Math.abs(deltaY), maxAvailableY);
      // Ensure minimum scroll distance for gesture recognition
      const minScrollY = Math.min(minScrollDistance, actualScrollDistanceY);
      actualScrollDistanceY = Math.max(minScrollY, actualScrollDistanceY);
    }

    // Calculate final end coordinates, ensuring they stay within screen bounds
    const endX = Math.round(
      deltaX === 0
        ? start.x // No horizontal movement
        : deltaX > 0
          ? Math.min(maxWidth, start.x + actualScrollDistanceX) // Scroll right, cap at maxWidth
          : Math.max(0, start.x - actualScrollDistanceX), // Scroll left, cap at 0
    );

    const endY = Math.round(
      deltaY === 0
        ? start.y // No vertical movement
        : deltaY > 0
          ? Math.min(maxHeight, start.y + actualScrollDistanceY) // Scroll down, cap at maxHeight
          : Math.max(0, start.y - actualScrollDistanceY), // Scroll up, cap at 0
    );

    if (
      (deltaX !== 0 && (endX - start.x) * deltaX <= 0) ||
      (deltaY !== 0 && (endY - start.y) * deltaY <= 0)
    ) {
      throw new Error(
        'No space to scroll from the located point; choose a point farther from the screen edge',
      );
    }

    return { x: endX, y: endY };
  }

  private warnScrollDistanceClamped(
    direction: ScrollDirection,
    requestedDistance: number,
    appliedDistance: number,
  ): void {
    if (requestedDistance <= appliedDistance) {
      return;
    }

    const scrollToSuggestion: Record<ScrollDirection, string> = {
      down: 'scrollToBottom',
      up: 'scrollToTop',
      left: 'scrollToLeft',
      right: 'scrollToRight',
    };
    const edgeLabel: Record<ScrollDirection, string> = {
      down: 'bottom',
      up: 'top',
      left: 'left edge',
      right: 'right edge',
    };

    warnDevice(
      `[midscene] Android ADB swipe coordinates must stay within the screen bounds. The requested scroll distance (${requestedDistance}px) exceeds the maximum single swipe distance (${appliedDistance}px) from the current start point, so it will be clamped. If you want to scroll to the ${edgeLabel[direction]}, use ${scrollToSuggestion[direction]} instead.`,
    );
  }

  async screenshotBase64(): Promise<string> {
    debugDevice('screenshotBase64 begin');

    const adapter = this.getScrcpyAdapter();

    // Determine screenshot strategy. 'always-yadb' bypasses scrcpy /
    // adb.takeScreenshot / screencap and captures directly via the yadb tool.
    // Use it when screencap yields black frames for secure (FLAG_SECURE)
    // content while yadb captures it correctly (e.g. rooted / Magisk-hooked
    // devices, or Android versions where yadb's secure virtual display works).
    const screenshotStrategy =
      this.options?.screenshotStrategy ||
      (globalConfigManager.getEnvConfigValue(
        MIDSCENE_ANDROID_SCREENSHOT_STRATEGY,
      ) as 'auto' | 'always-yadb' | undefined) ||
      SCREENSHOT_STRATEGY_AUTO;

    if (screenshotStrategy === SCREENSHOT_STRATEGY_ALWAYS_YADB) {
      return this.prepareFallbackScreenshot(
        await this.screenshotBase64ViaYadb(),
      );
    }

    // Try scrcpy mode first (if enabled and initialized)
    if (adapter.isEnabled()) {
      try {
        debugDevice('Attempting scrcpy screenshot...');
        const scrcpyDeviceInfo = await this.getDevicePhysicalInfo();
        const result = await adapter.screenshotBase64(scrcpyDeviceInfo);
        debugDevice('screenshotBase64 end (scrcpy mode)');
        return result;
      } catch (error) {
        const diagnostic = isScrcpyFreshFrameUnavailableError(error)
          ? `\n${formatScrcpyFreshFrameFailure(error)}`
          : '';
        warnDevice(
          `Scrcpy screenshot failed, falling back to standard ADB method.${diagnostic}\nError: ${error}`,
        );
        // Continue to standard ADB path
      }
    }

    // Standard ADB screenshot path
    const adb = await this.getAdb();
    let screenshotBuffer: Buffer | undefined;
    const useShellScreencap = typeof this.options?.displayId === 'number';

    try {
      // Skip takeScreenshot if it has failed consecutively, go directly to shell screencap
      if (
        !useShellScreencap &&
        this.takeScreenshotFailCount <
          AndroidDevice.TAKE_SCREENSHOT_FAIL_THRESHOLD
      ) {
        debugDevice('Taking screenshot via adb.takeScreenshot');
        screenshotBuffer = await (
          adb.takeScreenshot as unknown as () => Promise<Buffer>
        ).call(adb);
        debugDevice('adb.takeScreenshot completed');

        try {
          validateScreenshotBuffer(screenshotBuffer, {
            label: 'Screenshot',
            minBufferSize:
              this.options?.minScreenshotBufferSize ??
              AndroidDevice.DEFAULT_MIN_SCREENSHOT_BUFFER_SIZE,
          });
        } catch (validationError) {
          debugDevice(
            'Invalid screenshot buffer detected: %s',
            validationError instanceof Error
              ? validationError.message
              : String(validationError),
          );
          this.takeScreenshotFailCount++;
          throw validationError;
        }

        // Reset fail count on success
        this.takeScreenshotFailCount = 0;
      } else {
        if (
          this.takeScreenshotFailCount >=
          AndroidDevice.TAKE_SCREENSHOT_FAIL_THRESHOLD
        ) {
          debugDevice(
            'Skipping takeScreenshot (failed %d consecutive times), using shell screencap directly',
            this.takeScreenshotFailCount,
          );
        }
        throw new Error('Using shell screencap directly');
      }
    } catch (error) {
      debugDevice(
        `Taking screenshot via adb.takeScreenshot failed or was skipped: ${error}`,
      );
      const result = await this.captureScreenshotBase64FromDeviceFile(
        'Fallback screenshot',
        async (androidScreenshotPath) => {
          debugDevice('Fallback: taking screenshot via shell screencap');
          const displayId = this.options?.usePhysicalDisplayIdForScreenshot
            ? await this.getPhysicalDisplayId()
            : this.options?.displayId;
          const displayArg = displayId ? `-d ${displayId}` : '';
          try {
            await adb.shell(
              `screencap -p ${displayArg} ${androidScreenshotPath}`.trim(),
            );
            debugDevice('adb.shell screencap completed');
          } catch (screencapError) {
            debugDevice('screencap failed, using forceScreenshot');
            await this.forceScreenshot(androidScreenshotPath);
            debugDevice('forceScreenshot completed');
          }
        },
      );
      debugDevice('screenshotBase64 end (fallback)');
      return this.prepareFallbackScreenshot(result);
    }

    if (!screenshotBuffer) {
      throw new Error('Failed to capture screenshot: all methods failed');
    }

    debugDevice('Converting to base64');
    const result = createImgBase64ByFormat(
      'png',
      screenshotBuffer.toString('base64'),
    );
    debugDevice('screenshotBase64 end');
    return this.prepareFallbackScreenshot(result);
  }

  /**
   * Keep independently captured fallback images within the same maximum
   * dimension as scrcpy frames. Disabled scrcpy and maxSize=0 preserve the
   * original ADB/yadb image without parsing it.
   */
  private async prepareFallbackScreenshot(
    screenshotBase64: string,
  ): Promise<string> {
    const adapter = this.getScrcpyAdapter();
    if (!adapter.getStatus().enabled) return screenshotBase64;

    const { maxSize } = adapter.resolveConfig();
    if (maxSize === 0) return screenshotBase64;

    return constrainBase64ImageToMaxSize(screenshotBase64, { maxSize });
  }

  private async captureScreenshotBase64FromDeviceFile(
    label: string,
    capture: (androidScreenshotPath: string) => Promise<void>,
  ): Promise<string> {
    const adb = await this.getAdb();
    const screenshotId = Date.now().toString(36);
    const androidScreenshotPath = `/data/local/tmp/ms_${screenshotId}.png`;
    const localScreenshotPath = getTmpFile('png')!;

    try {
      await capture(androidScreenshotPath);

      debugDevice('Pulling screenshot file from device');
      await adb.pull(androidScreenshotPath, localScreenshotPath);
      debugDevice(`adb.pull completed, local path: ${localScreenshotPath}`);

      const screenshotBuffer = await fs.promises.readFile(localScreenshotPath);
      validateScreenshotBuffer(screenshotBuffer, {
        label,
        minBufferSize:
          this.options?.minScreenshotBufferSize ??
          AndroidDevice.DEFAULT_MIN_SCREENSHOT_BUFFER_SIZE,
      });

      debugDevice(
        `${label} validated successfully: ${screenshotBuffer.length} bytes`,
      );
      return createImgBase64ByFormat(
        'png',
        screenshotBuffer.toString('base64'),
      );
    } finally {
      // Fire-and-forget: delete the remote screenshot via a separate process
      // so the main ADB connection cannot be blocked by adb.shell's timeout.
      const adbPath = adb.executable?.path ?? 'adb';
      const adbDefaultArgs = adb.executable?.defaultArgs ?? [];
      const child = execFile(
        adbPath,
        [
          ...adbDefaultArgs,
          '-s',
          this.deviceId,
          'shell',
          `rm ${androidScreenshotPath}`,
        ],
        { timeout: 3000 },
        (error) => {
          if (error) {
            debugDevice(
              'Failed to delete remote screenshot: %s',
              error.message,
            );
          }
        },
      );
      child.unref();

      unlink(localScreenshotPath, (error) => {
        if (error && error.code !== 'ENOENT') {
          debugDevice('Failed to delete local screenshot: %s', error.message);
        }
      });
    }
  }

  /**
   * Capture a screenshot directly via the yadb tool, bypassing scrcpy,
   * adb.takeScreenshot, and screencap. Used when the screenshotStrategy is
   * 'always-yadb', e.g. when screencap produces black frames for secure
   * (FLAG_SECURE) content but yadb captures it correctly.
   */
  private async screenshotBase64ViaYadb(): Promise<string> {
    debugDevice('screenshotBase64ViaYadb begin');

    if (
      typeof this.options?.displayId === 'number' &&
      this.options.displayId !== 0
    ) {
      throw new Error(
        `screenshotStrategy 'always-yadb' cannot target non-default displayId=${this.options.displayId}. Use displayId=0 or screenshotStrategy 'auto'.`,
      );
    }

    const result = await this.captureScreenshotBase64FromDeviceFile(
      'Yadb screenshot',
      async (androidScreenshotPath) => {
        debugDevice('Taking screenshot via yadb (always-yadb strategy)');
        await this.forceScreenshot(androidScreenshotPath);
        debugDevice('forceScreenshot completed');
      },
    );
    debugDevice('screenshotBase64ViaYadb end');
    return result;
  }

  async clearInput(element?: ElementInfo): Promise<void> {
    await this.visualActions.clearInput(element);
  }

  private async clearInputRaw(element?: ElementInfo): Promise<void> {
    if (element) {
      await this.tapPoint({ x: element.center[0], y: element.center[1] });
    }

    const adb = await this.getAdb();
    await this.clearInputWithKeyboard(adb);

    if (await adb.isSoftKeyboardPresent()) {
      return;
    }

    if (element) {
      await this.tapPoint({ x: element.center[0], y: element.center[1] });
    }
  }

  private async clearInputWithKeyboard(adb: ADB): Promise<void> {
    const isNonDefaultDisplay =
      typeof this.options?.displayId === 'number' &&
      this.options.displayId !== 0;
    const imeStrategy =
      (this.options?.imeStrategy ||
        globalConfigManager.getEnvConfigValue(MIDSCENE_ANDROID_IME_STRATEGY)) ??
      IME_STRATEGY_YADB_FOR_NON_ASCII;

    if (!isNonDefaultDisplay && imeStrategy === IME_STRATEGY_ALWAYS_YADB) {
      // Honor the explicit compatibility strategy on the default display.
      await this.ensureYadb();
      await adb.shell(
        // `app_process` (ART launcher) does not accept the `-d <displayId>` flag.
        'app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -keyboardClear',
      );
      return;
    }

    // Avoid Ctrl+A because some Huawei/HarmonyOS ROMs silently treat the
    // Android 12+ `input keycombination` command as a printable "a" while
    // returning success. MOVE_END positions a common single-line field at
    // the end; paired backward/forward deletions retain the existing 100-key
    // clearing bound and still work from the current cursor if an OEM ignores
    // MOVE_END. This display-aware command avoids Android 12-specific shell
    // syntax and does not require yadb to be installed.
    const keys: number[] = [androidClearInputKeyCodes.moveEnd];
    for (let index = 0; index < androidTextClearKeyRepeatCount; index++) {
      keys.push(
        androidClearInputKeyCodes.backwardDelete,
        androidClearInputKeyCodes.forwardDelete,
      );
    }
    await this.shellInputKeyevent(...keys);
  }

  async forceScreenshot(path: string): Promise<void> {
    // screenshot which is forbidden by app
    await this.ensureYadb();

    const adb = await this.getAdb();

    await adb.shell(
      `app_process -Djava.class.path=/data/local/tmp/yadb /data/local/tmp com.ysbing.yadb.Main -screenshot ${path}`,
    );
  }

  async url(): Promise<string> {
    return '';
  }

  async scrollUntilTop(startPoint?: Point): Promise<void> {
    await this.visualActions.scrollUntilTop(startPoint);
  }

  private async scrollUntilTopRaw(startPoint?: Point): Promise<void> {
    if (startPoint) {
      const { height } = await this.size();
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = { x: start.x, y: Math.round(height) };

      await repeat(defaultScrollUntilTimes, () =>
        this.dragPoint(start, end, defaultFastScrollDuration),
      );
      await sleep(1000);
      return;
    }

    await repeat(defaultScrollUntilTimes, () =>
      this.scrollRaw(0, -9999999, defaultFastScrollDuration),
    );
    await sleep(1000);
  }

  async scrollUntilBottom(startPoint?: Point): Promise<void> {
    await this.visualActions.scrollUntilBottom(startPoint);
  }

  private async scrollUntilBottomRaw(startPoint?: Point): Promise<void> {
    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = { x: start.x, y: 0 };

      await repeat(defaultScrollUntilTimes, () =>
        this.dragPoint(start, end, defaultFastScrollDuration),
      );
      await sleep(1000);
      return;
    }

    await repeat(defaultScrollUntilTimes, () =>
      this.scrollRaw(0, 9999999, defaultFastScrollDuration),
    );
    await sleep(1000);
  }

  async scrollUntilLeft(startPoint?: Point): Promise<void> {
    await this.visualActions.scrollUntilLeft(startPoint);
  }

  private async scrollUntilLeftRaw(startPoint?: Point): Promise<void> {
    if (startPoint) {
      const { width } = await this.size();
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = { x: Math.round(width), y: start.y };

      await repeat(defaultScrollUntilTimes, () =>
        this.dragPoint(start, end, defaultFastScrollDuration),
      );
      await sleep(1000);
      return;
    }

    await repeat(defaultScrollUntilTimes, () =>
      this.scrollRaw(-9999999, 0, defaultFastScrollDuration),
    );
    await sleep(1000);
  }

  async scrollUntilRight(startPoint?: Point): Promise<void> {
    await this.visualActions.scrollUntilRight(startPoint);
  }

  private async scrollUntilRightRaw(startPoint?: Point): Promise<void> {
    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = { x: 0, y: start.y };

      await repeat(defaultScrollUntilTimes, () =>
        this.dragPoint(start, end, defaultFastScrollDuration),
      );
      await sleep(1000);
      return;
    }

    await repeat(defaultScrollUntilTimes, () =>
      this.scrollRaw(9999999, 0, defaultFastScrollDuration),
    );
    await sleep(1000);
  }

  // Keep default browsing gestures inside the screen and leave overlapping
  // content between observations. Content displacement remains OS/control dependent.
  private async scrollDefault(
    direction: 'up' | 'down' | 'left' | 'right',
  ): Promise<void> {
    const { from, to } = resolveDefaultMobileScroll(
      direction,
      await this.size(),
    );
    const duration = defaultNormalScrollDuration;
    await this.swipePoint(from, to, duration);
  }

  async scrollUp(distance?: number, startPoint?: Point): Promise<void> {
    await this.visualActions.scrollUp(distance, startPoint);
  }

  private async scrollUpRaw(
    distance?: number,
    startPoint?: Point,
  ): Promise<void> {
    if (distance === undefined && !startPoint) {
      return this.scrollDefault('up');
    }
    const { width, height } = await this.size();
    const scrollDistance = Math.round(distance || height);
    const hasExplicitDistance = distance !== undefined;

    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = this.calculateScrollEndPoint(
        start,
        0,
        scrollDistance,
        width,
        height,
      );
      if (hasExplicitDistance) {
        this.warnScrollDistanceClamped(
          'up',
          scrollDistance,
          Math.abs(end.y - start.y),
        );
      }
      await this.dragPoint(start, end);
      return;
    }

    await this.scrollRaw(
      0,
      -scrollDistance,
      undefined,
      hasExplicitDistance,
      'up',
    );
  }

  async scrollDown(distance?: number, startPoint?: Point): Promise<void> {
    await this.visualActions.scrollDown(distance, startPoint);
  }

  private async scrollDownRaw(
    distance?: number,
    startPoint?: Point,
  ): Promise<void> {
    if (distance === undefined && !startPoint) {
      return this.scrollDefault('down');
    }
    const { width, height } = await this.size();
    const scrollDistance = Math.round(distance || height);
    const hasExplicitDistance = distance !== undefined;

    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = this.calculateScrollEndPoint(
        start,
        0,
        -scrollDistance,
        width,
        height,
      );
      if (hasExplicitDistance) {
        this.warnScrollDistanceClamped(
          'down',
          scrollDistance,
          Math.abs(end.y - start.y),
        );
      }
      await this.dragPoint(start, end);
      return;
    }

    await this.scrollRaw(
      0,
      scrollDistance,
      undefined,
      hasExplicitDistance,
      'down',
    );
  }

  async scrollLeft(distance?: number, startPoint?: Point): Promise<void> {
    await this.visualActions.scrollLeft(distance, startPoint);
  }

  private async scrollLeftRaw(
    distance?: number,
    startPoint?: Point,
  ): Promise<void> {
    if (distance === undefined && !startPoint) {
      return this.scrollDefault('left');
    }
    const { width, height } = await this.size();
    const scrollDistance = Math.round(distance || width);
    const hasExplicitDistance = distance !== undefined;

    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = this.calculateScrollEndPoint(
        start,
        scrollDistance,
        0,
        width,
        height,
      );
      if (hasExplicitDistance) {
        this.warnScrollDistanceClamped(
          'left',
          scrollDistance,
          Math.abs(end.x - start.x),
        );
      }
      await this.dragPoint(start, end);
      return;
    }

    await this.scrollRaw(
      -scrollDistance,
      0,
      undefined,
      hasExplicitDistance,
      'left',
    );
  }

  async scrollRight(distance?: number, startPoint?: Point): Promise<void> {
    await this.visualActions.scrollRight(distance, startPoint);
  }

  private async scrollRightRaw(
    distance?: number,
    startPoint?: Point,
  ): Promise<void> {
    if (distance === undefined && !startPoint) {
      return this.scrollDefault('right');
    }
    const { width, height } = await this.size();
    const scrollDistance = Math.round(distance || width);
    const hasExplicitDistance = distance !== undefined;

    if (startPoint) {
      const start = {
        x: Math.round(startPoint.left),
        y: Math.round(startPoint.top),
      };
      const end = this.calculateScrollEndPoint(
        start,
        -scrollDistance,
        0,
        width,
        height,
      );
      if (hasExplicitDistance) {
        this.warnScrollDistanceClamped(
          'right',
          scrollDistance,
          Math.abs(end.x - start.x),
        );
      }
      await this.dragPoint(start, end);
      return;
    }

    await this.scrollRaw(
      scrollDistance,
      0,
      undefined,
      hasExplicitDistance,
      'right',
    );
  }

  async ensureYadb() {
    // Push the YADB tool to the device only once
    if (!this.yadbPushed) {
      const adb = await this.getAdb();
      const yadbBin = this.resolveYadbBinPath();
      await adb.push(yadbBin, '/data/local/tmp');
      this.yadbPushed = true;
    }
  }

  private resolveYadbBinPath(): string {
    const androidPkgJson = createRequire(import.meta.url).resolve(
      '@midscene/android/package.json',
    );
    return resolveExternalResourcePath(
      path.join(path.dirname(androidPkgJson), 'bin', 'yadb'),
    );
  }

  /**
   * Check if text contains characters that may cause issues with ADB inputText.
   * appium-adb's inputText has known bugs with certain characters:
   * - Backslash causes broken shell quoting
   * - Backtick is not escaped at all
   * - Text containing both " and ' throws an error
   * - Dollar sign can cause variable expansion issues
   *
   * For these characters, we route through yadb which handles them correctly
   * via escapeForShell + double-quoted shell context.
   */
  private shouldUseYadbForText(text: string): boolean {
    // Check for any non-ASCII characters (code point >= 128)
    // This covers Latin Unicode characters (ö, é, ñ), Chinese, Japanese, etc.
    const hasNonAscii = /[\x80-\uFFFF]/.test(text);

    // Check for format specifiers that may cause issues in shell
    // % can be interpreted as format specifier in some contexts
    const hasFormatSpecifiers = /%[a-zA-Z]/.test(text);

    // Check for shell-special characters that appium-adb's inputText cannot handle correctly:
    // \ (backslash) - causes broken quoting in inputText
    // ` (backtick) - not escaped by inputText, causes command substitution
    // $ (dollar) - can cause variable expansion issues with double escaping
    const hasShellSpecialChars = /[\\`$]/.test(text);

    // appium-adb throws if text contains both " and '
    const hasBothQuotes = text.includes('"') && text.includes("'");

    return (
      hasNonAscii ||
      hasFormatSpecifiers ||
      hasShellSpecialChars ||
      hasBothQuotes
    );
  }

  private async hasComposingIme(): Promise<boolean> {
    try {
      // Query once per input so a user switching keyboards takes effect immediately.
      const adb = await this.getAdb();
      const id = await adb.shell('settings get secure default_input_method');
      const packageName = id.trim().toLowerCase().split('/')[0];
      return COMPOSING_IME_PACKAGE_PREFIXES.some(
        (prefix) =>
          packageName === prefix ||
          packageName.startsWith(`${prefix}.`) ||
          packageName.startsWith(`${prefix}_`),
      );
    } catch {
      // Detection is best-effort; preserve native input if settings is unavailable.
      return false;
    }
  }

  private async typeText(
    text: string,
    options?: AndroidDeviceInputOpt,
    resolvedInputOptions = resolveTextInputOptions(options, this.options),
  ): Promise<void> {
    if (!text) return;
    const IME_STRATEGY =
      (this.options?.imeStrategy ||
        globalConfigManager.getEnvConfigValue(MIDSCENE_ANDROID_IME_STRATEGY)) ??
      IME_STRATEGY_YADB_FOR_NON_ASCII;
    const shouldAutoDismissKeyboard =
      options?.autoDismissKeyboard ?? this.options?.autoDismissKeyboard ?? true;
    const { inputStrategy, keyboardTypeDelay: typeDelay } =
      resolvedInputOptions;
    const inputYadbSequentially = inputStrategy === 'sequential';

    // yadb (app_process) cannot target a non-default display. If a displayId
    // other than 0 is configured and the text requires yadb, we throw rather
    // than silently falling back to `input text` (which would corrupt the
    // content or land it on the wrong screen).
    const isNonDefaultDisplay =
      typeof this.options?.displayId === 'number' &&
      this.options.displayId !== 0;

    // Decide input path for the entire text, not per-segment.
    const needsYadb =
      IME_STRATEGY === IME_STRATEGY_ALWAYS_YADB ||
      (IME_STRATEGY === IME_STRATEGY_YADB_FOR_NON_ASCII &&
        this.shouldUseYadbForText(text));

    if (isNonDefaultDisplay && needsYadb) {
      const reason =
        IME_STRATEGY === IME_STRATEGY_ALWAYS_YADB
          ? `imeStrategy 'always-yadb' requires yadb`
          : 'text contains characters that require yadb (non-ASCII, format specifiers, or mixed quotes)';
      throw new Error(
        `${reason}, but yadb (app_process) cannot target non-default displayId=${this.options?.displayId}. Use displayId=0 or a different imeStrategy.`,
      );
    }

    const commitComposingText =
      !needsYadb &&
      !isNonDefaultDisplay &&
      IME_STRATEGY === IME_STRATEGY_YADB_FOR_NON_ASCII &&
      shouldAutoDismissKeyboard === false &&
      (await this.hasComposingIme());

    if (needsYadb || commitComposingText) {
      if (inputYadbSequentially) {
        await sendTextSequentially(
          text,
          {
            sendCharacter: (character) =>
              this.execYadbRaw(escapeForShell(character)),
            wait: sleep,
          },
          { delayMs: typeDelay },
        );
      } else {
        // yadb handles newlines natively: escapeForShell converts \n (0x0A)
        // to literal \n (two chars), which yadb interprets back as newline.
        // Single adb call for the entire text.
        await this.execYadbRaw(escapeForShell(text));
      }
    } else {
      // Use the display-aware `input text` primitive. Handles shell escaping,
      // newline splitting, and per-character typing delay internally.
      await this.shellInputText(text, resolvedInputOptions);
    }

    if (shouldAutoDismissKeyboard === true) {
      await this.hideKeyboardRaw(options);
    }
  }

  private normalizeKeyName(key: string): string {
    // Handle case-insensitive key mapping
    const keyMap: Record<string, string> = {
      // Basic keys
      enter: 'Enter',
      backspace: 'Backspace',
      tab: 'Tab',
      escape: 'Escape',
      esc: 'Escape', // Common abbreviation
      home: 'Home',
      end: 'End',
      // Arrow keys
      arrowup: 'ArrowUp',
      arrowdown: 'ArrowDown',
      arrowleft: 'ArrowLeft',
      arrowright: 'ArrowRight',
      up: 'ArrowUp', // Common shortcuts
      down: 'ArrowDown',
      left: 'ArrowLeft',
      right: 'ArrowRight',
    };

    const lowerKey = key.toLowerCase();
    return keyMap[lowerKey] || key; // Return original key if no mapping found
  }

  private async pressKey(key: string): Promise<void> {
    if (key.trim() !== '+' && key.includes('+')) {
      throw new Error(
        `Android keyboardPress does not support key combinations: ${JSON.stringify(key)}`,
      );
    }

    // Map web keys to Android key codes (numbers)
    const keyCodeMap: Record<string, number> = {
      Enter: 66,
      Backspace: 67,
      Tab: 61,
      ArrowUp: 19,
      ArrowDown: 20,
      ArrowLeft: 21,
      ArrowRight: 22,
      Escape: 111,
      Home: 3,
      End: 123,
    };

    // Normalize key to handle case-insensitive matching
    const normalizedKey = this.normalizeKeyName(key);
    const keyCode = keyCodeMap[normalizedKey];
    if (keyCode !== undefined) {
      await this.shellInputKeyevent(keyCode);
    } else {
      // for keys not in the mapping table, try to get its ASCII code (if it's a single character)
      if (key.length === 1) {
        const asciiCode = key.toUpperCase().charCodeAt(0);
        // Android key codes, A-Z is 29-54
        if (asciiCode >= 65 && asciiCode <= 90) {
          await this.shellInputKeyevent(asciiCode - 36); // 65-36=29 (A's key code)
        }
      }
    }
  }

  private async tapPoint(point: PointerPoint): Promise<void> {
    const adb = await this.getAdb();

    // Use adjusted coordinates
    const { x: adjustedX, y: adjustedY } = await this.adjustCoordinates(
      point.x,
      point.y,
    );
    await adb.shell(
      `input${this.getDisplayArg()} swipe ${adjustedX} ${adjustedY} ${adjustedX} ${adjustedY} 150`,
    );
  }

  private async doubleTapPoint(point: PointerPoint): Promise<void> {
    const adb = await this.getAdb();
    const { x: adjustedX, y: adjustedY } = await this.adjustCoordinates(
      point.x,
      point.y,
    );

    // Use input tap for double-click as it generates proper touch events
    // that Android can recognize as a double-click gesture
    const tapCommand = `input${this.getDisplayArg()} tap ${adjustedX} ${adjustedY}`;
    await adb.shell(tapCommand);
    // Short delay between taps for double-click recognition
    await sleep(50);
    await adb.shell(tapCommand);
  }

  async mouseMove(): Promise<void> {
    // ADB doesn't have direct cursor movement functionality
    // This is a no-op, as ADB doesn't support direct mouse movement
    return Promise.resolve();
  }

  private async dragPoint(
    from: PointerPoint,
    to: PointerPoint,
    duration?: number,
  ): Promise<void> {
    await this.swipePoint(from, to, duration ?? defaultNormalScrollDuration);
  }

  private async swipePoint(
    from: PointerPoint,
    to: PointerPoint,
    duration: number,
  ): Promise<void> {
    const adb = await this.getAdb();
    const { x: fromX, y: fromY } = await this.adjustCoordinates(from.x, from.y);
    const { x: toX, y: toY } = await this.adjustCoordinates(to.x, to.y);

    await adb.shell(
      `input${this.getDisplayArg()} swipe ${fromX} ${fromY} ${toX} ${toY} ${duration}`,
    );
  }

  async scroll(
    deltaX: number,
    deltaY: number,
    duration?: number,
    warnOnClamp = false,
    direction?: ScrollDirection,
  ): Promise<void> {
    await this.visualActions.scroll(
      deltaX,
      deltaY,
      duration,
      warnOnClamp,
      direction,
    );
  }

  private async scrollRaw(
    deltaX: number,
    deltaY: number,
    duration?: number,
    warnOnClamp = false,
    direction?: ScrollDirection,
  ): Promise<void> {
    // Input validation
    if (deltaX === 0 && deltaY === 0) {
      throw new Error('Scroll distance cannot be zero in both directions');
    }

    const { width, height } = await this.size();

    // Calculate the starting and ending points of the swipe
    const n = 4; // Divide the screen into n equal parts

    // Set the starting point on the side the finger travels away from, so the
    // gesture keeps (n-1)/n of the screen as usable travel. The end point is
    // `start - delta`, so a positive delta moves the finger toward 0 and must
    // start far from it. An axis with no delta contributes no travel, so it is
    // centered: that coordinate only decides which scrollable container
    // receives the gesture, and the center is the most likely to sit on the
    // main content.
    const axisStart = (delta: number, size: number) =>
      delta === 0
        ? Math.round(size / 2)
        : Math.round(delta < 0 ? size / n : (n - 1) * (size / n));
    const startX = axisStart(deltaX, width);
    const startY = axisStart(deltaY, height);

    // Calculate the maximum swipeable range so end coordinates stay in bounds.
    // endX = startX - deltaX, endY = startY - deltaY
    // Therefore:
    //  - deltaX > 0 means moving left: max distance is startX
    //  - deltaX < 0 means moving right: max distance is width - startX
    //  - deltaY > 0 means moving up: max distance is startY
    //  - deltaY < 0 means moving down: max distance is height - startY
    const maxPositiveDeltaX = startX;
    const maxNegativeDeltaX = width - startX;
    const maxPositiveDeltaY = startY;
    const maxNegativeDeltaY = height - startY;
    const originalDeltaX = deltaX;
    const originalDeltaY = deltaY;

    // Limit the swipe distance
    deltaX = Math.max(-maxNegativeDeltaX, Math.min(deltaX, maxPositiveDeltaX));
    deltaY = Math.max(-maxNegativeDeltaY, Math.min(deltaY, maxPositiveDeltaY));

    if (
      warnOnClamp &&
      direction &&
      (deltaX !== originalDeltaX || deltaY !== originalDeltaY)
    ) {
      const requestedDistance =
        direction === 'left' || direction === 'right'
          ? Math.abs(originalDeltaX)
          : Math.abs(originalDeltaY);
      const appliedDistance =
        direction === 'left' || direction === 'right'
          ? Math.abs(deltaX)
          : Math.abs(deltaY);
      this.warnScrollDistanceClamped(
        direction,
        requestedDistance,
        appliedDistance,
      );
    }

    // Calculate the end coordinates. The finger moves opposite to the delta:
    // a positive deltaY (scroll down, reveal content below) drags the finger
    // upward, which moves the content up and brings lower content into view.
    const endX = Math.round(startX - deltaX);
    const endY = Math.round(startY - deltaY);

    const swipeDuration = duration ?? defaultNormalScrollDuration;

    await this.swipePoint(
      { x: startX, y: startY },
      { x: endX, y: endY },
      swipeDuration,
    );
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;

    // Clear cached values
    this.cachedPhysicalDisplayId = undefined;
    this.cachedScreenSize = null;
    this.cachedOrientation = null;
    this.cachedAdjustScale = null;

    // Disconnect scrcpy if active
    if (this.scrcpyAdapter) {
      await this.scrcpyAdapter.disconnect();
      this.scrcpyAdapter = null;
    }

    try {
      if (this.adb) {
        this.adb = null;
      }
    } catch (error) {
      console.error('Error during cleanup:', error);
    }

    this.connectingAdb = null;
    this.yadbPushed = false;
  }

  /**
   * Get the current device-local time as a formatted string.
   * This avoids formatting an Android epoch timestamp in the host machine's
   * timezone, which can disagree with the device status bar.
   */
  async getDeviceLocalTimeString(
    format = 'YYYY-MM-DD HH:mm:ss',
  ): Promise<string> {
    const adb = await this.getAdb();
    try {
      const stdout = await adb.shell('date +%Y-%m-%dT%H:%M:%S');
      const match = stdout
        .trim()
        .match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/);

      if (!match) {
        throw new Error(`Invalid device time format: ${stdout}`);
      }

      const [, year, month, day, hours, minutes, seconds] = match;
      const timeString = format
        .replace('YYYY', year)
        .replace('MM', month)
        .replace('DD', day)
        .replace('HH', hours)
        .replace('mm', minutes)
        .replace('ss', seconds);

      debugDevice(`Got device local time: ${timeString}`);
      return `${timeString} (${format})`;
    } catch (error) {
      debugDevice(`Failed to get device local time: ${error}`);
      throw new Error(`Failed to get device local time: ${error}`);
    }
  }

  async back(): Promise<void> {
    await this.visualActions.back();
  }

  private async backRaw(): Promise<void> {
    await this.shellInputKeyevent(4); // KEYCODE_BACK
  }

  async home(): Promise<void> {
    await this.visualActions.home();
  }

  private async homeRaw(): Promise<void> {
    await this.shellInputKeyevent(3); // KEYCODE_HOME
  }

  async recentApps(): Promise<void> {
    await this.visualActions.recentApps();
  }

  private async recentAppsRaw(): Promise<void> {
    await this.shellInputKeyevent(187); // KEYCODE_APP_SWITCH
  }

  private async longPressPoint(
    point: PointerPoint,
    duration = 2000,
  ): Promise<void> {
    const adb = await this.getAdb();

    // Use adjusted coordinates
    const { x: adjustedX, y: adjustedY } = await this.adjustCoordinates(
      point.x,
      point.y,
    );
    await adb.shell(
      `input${this.getDisplayArg()} swipe ${adjustedX} ${adjustedY} ${adjustedX} ${adjustedY} ${duration}`,
    );
  }

  async pullDown(
    startPoint?: Point,
    distance?: number,
    duration = 800,
  ): Promise<void> {
    await this.visualActions.pullDown(startPoint, distance, duration);
  }

  private async pullDownRaw(
    startPoint?: Point,
    distance?: number,
    duration = 800,
  ): Promise<void> {
    const { width, height } = await this.size();

    // Default start point is near top of screen (but not too close to edge)
    const start = startPoint
      ? { x: Math.round(startPoint.left), y: Math.round(startPoint.top) }
      : { x: Math.round(width / 2), y: Math.round(height * 0.15) };

    // Default distance is larger to ensure refresh is triggered
    const pullDistance = Math.round(distance || height * 0.5);
    const end = { x: start.x, y: start.y + pullDistance };

    // Use custom drag with specified duration for better pull-to-refresh detection
    await this.pullDragRaw(start, end, duration);
    await sleep(200); // Give more time for refresh to start
  }

  async pullDrag(
    from: { x: number; y: number },
    to: { x: number; y: number },
    duration: number,
  ): Promise<void> {
    await this.visualActions.pullDrag(from, to, duration);
  }

  private async pullDragRaw(
    from: PointerPoint,
    to: PointerPoint,
    duration: number,
  ): Promise<void> {
    await this.swipePoint(from, to, duration);
  }

  async pullUp(
    startPoint?: Point,
    distance?: number,
    duration = 600,
  ): Promise<void> {
    await this.visualActions.pullUp(startPoint, distance, duration);
  }

  private async pullUpRaw(
    startPoint?: Point,
    distance?: number,
    duration = 600,
  ): Promise<void> {
    const { width, height } = await this.size();

    // Default start point is bottom center of screen
    const start = startPoint
      ? { x: Math.round(startPoint.left), y: Math.round(startPoint.top) }
      : { x: Math.round(width / 2), y: Math.round(height * 0.85) };

    // Default distance is 1/3 of screen height
    const pullDistance = Math.round(distance || height * 0.4);
    const end = { x: start.x, y: start.y - pullDistance };

    // Use pullDrag for consistent pull gesture handling
    await this.pullDragRaw(start, end, duration);
    await sleep(100);
  }

  private getDisplayArg(): string {
    return typeof this.options?.displayId === 'number'
      ? ` -d ${this.options.displayId}`
      : '';
  }

  /**
   * Send one or more Android keyevent codes via `input -d <id> keyevent`.
   * Centralizes the display-aware keyevent primitive so callers don't have
   * to hand-write `input${displayArg} keyevent` everywhere.
   */
  private async shellInputKeyevent(...keyCodes: number[]): Promise<void> {
    const adb = await this.getAdb();
    await adb.shell(
      `input${this.getDisplayArg()} keyevent ${keyCodes.join(' ')}`,
    );
  }

  /**
   * Send text via `input -d <id> text` with proper shell escaping and
   * optional per-character typing delay.
   *
   * Handles:
   * - Display targeting via getDisplayArg()
   * - Shell-special character protection (single-quote wrapping)
   * - Newline splitting (input text can't handle \n; Enter keyevent is sent)
   * - Per-character typing delay when keyboardTypeDelay > 0
   */
  private async shellInputText(
    text: string,
    inputOptions: ResolvedTextInputOptions,
  ): Promise<void> {
    const adb = await this.getAdb();
    const displayArg = this.getDisplayArg();
    const typeDelay = inputOptions.keyboardTypeDelay;
    const inputSequentially = shouldInputSequentially(inputOptions);

    // input text cannot handle newlines; split and press Enter between segments.
    const segments = text.split('\n');
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].length > 0) {
        if (inputSequentially) {
          // Per-character typing with delay. Each char is shell-escaped.
          await sendTextSequentially(
            segments[i],
            {
              sendCharacter: (character) =>
                adb.shell(
                  `input${displayArg} text ${shellEscapeArg(character)}`,
                ),
              wait: sleep,
            },
            {
              delayMs: typeDelay,
              delayAfterLast: inputOptions.inputStrategy === 'legacy',
            },
          );
        } else {
          // Burst the whole segment. shellEscapeArg protects against
          // shell metacharacters (&, ;, ', $, etc.).
          await adb.shell(
            `input${displayArg} text ${shellEscapeArg(segments[i])}`,
          );
        }
      }
      if (i < segments.length - 1) {
        await this.shellInputKeyevent(66); // KEYCODE_ENTER
      }
    }
  }

  /**
   * yadb (launched via `app_process`) cannot target a specific display and
   * always acts on the default display. When a non-default display is
   * configured, warn so the caller knows the operation lands on the main
   * screen instead of failing silently. Unlike pinch, keyboard operations also
   * have an `input`-based path, so we warn rather than throw.
   */
  private warnYadbOnNonDefaultDisplay(operation: string): void {
    if (
      typeof this.options?.displayId === 'number' &&
      this.options.displayId !== 0
    ) {
      warnDevice(
        `yadb ${operation} cannot target display ${this.options.displayId}; it will act on the default display.`,
      );
    }
  }

  async getPhysicalDisplayId(): Promise<string | null> {
    return this.resolvePhysicalDisplayId();
  }

  private async resolvePhysicalDisplayId(
    displayDump?: string,
  ): Promise<string | null> {
    // Return cached value if available
    if (this.cachedPhysicalDisplayId !== undefined) {
      return this.cachedPhysicalDisplayId;
    }

    if (typeof this.options?.displayId !== 'number') {
      this.cachedPhysicalDisplayId = null;
      return null;
    }

    const adb = await this.getAdb();
    try {
      const resolvedDisplayDump =
        displayDump ?? (await adb.shell('dumpsys display'));
      const logicalDisplayPhysicalId = physicalDisplayIdForLogicalDisplay(
        resolvedDisplayDump,
        this.options.displayId,
      );
      if (logicalDisplayPhysicalId) {
        this.cachedPhysicalDisplayId = logicalDisplayPhysicalId;
        debugDevice(
          `Found and cached physical display ID: ${logicalDisplayPhysicalId} for logical display ID: ${this.options.displayId}`,
        );
        return this.cachedPhysicalDisplayId;
      }

      const stdout = await adb.shell(
        `dumpsys SurfaceFlinger --display-id ${this.options.displayId}`,
      );

      // Parse the output to extract the physical display ID
      // Look for a pattern like "Display 123456789 (HWC display N):" where N matches our display ID
      const regex = new RegExp(
        `Display (\\d+) \\(HWC display ${this.options.displayId}\\):`,
      );
      const displayMatch = stdout.match(regex);
      if (displayMatch?.[1]) {
        this.cachedPhysicalDisplayId = displayMatch[1];
        debugDevice(
          `Found and cached physical display ID: ${displayMatch[1]} for display ID: ${this.options.displayId}`,
        );
        return this.cachedPhysicalDisplayId;
      }

      this.cachedPhysicalDisplayId = null;
      debugDevice(
        `Could not find physical display ID for display ID: ${this.options.displayId}`,
      );
      return null;
    } catch (error) {
      debugDevice(`Error getting physical display ID: ${error}`);
      this.cachedPhysicalDisplayId = null;
      return null;
    }
  }

  async hideKeyboard(
    options?: AndroidDeviceInputOpt,
    timeoutMs = 1000,
  ): Promise<boolean> {
    return this.visualActions.hideKeyboard(options, timeoutMs);
  }

  private async hideKeyboardRaw(
    options?: AndroidDeviceInputOpt,
    timeoutMs = 1000,
  ): Promise<boolean> {
    const adb = await this.getAdb();
    const keyboardDismissStrategy =
      options?.keyboardDismissStrategy ??
      this.options?.keyboardDismissStrategy ??
      'esc-first';

    // Check if keyboard is shown
    const keyboardStatus = await adb.isSoftKeyboardPresent();
    const isKeyboardShown =
      typeof keyboardStatus === 'boolean'
        ? keyboardStatus
        : keyboardStatus?.isKeyboardShown;

    if (!isKeyboardShown) {
      debugDevice('Keyboard has no UI; no closing necessary');
      return false;
    }

    // Determine key codes order based on strategy
    const keyCodes =
      keyboardDismissStrategy === 'back-first'
        ? [4, 111] // KEYCODE_BACK, KEYCODE_ESCAPE
        : [111, 4]; // KEYCODE_ESCAPE, KEYCODE_BACK

    // Try each key code with waiting
    for (const keyCode of keyCodes) {
      await this.shellInputKeyevent(keyCode);

      // Wait for keyboard to be hidden with timeout
      const startTime = Date.now();
      const intervalMs = 100;

      while (Date.now() - startTime < timeoutMs) {
        await sleep(intervalMs);

        const currentStatus = await adb.isSoftKeyboardPresent();
        const isStillShown =
          typeof currentStatus === 'boolean'
            ? currentStatus
            : currentStatus?.isKeyboardShown;

        if (!isStillShown) {
          debugDevice(`Keyboard hidden successfully with keycode ${keyCode}`);
          return true;
        }
      }

      debugDevice(
        `Keyboard still shown after keycode ${keyCode}, trying next key`,
      );
    }

    warnDevice(
      'Warning: Failed to hide the software keyboard after trying both ESC and BACK keys',
    );
    return false;
  }
}

/**
 * Platform-specific action definitions for Android
 * Single source of truth for both runtime behavior and type definitions
 */
const runAdbShellParamSchema = z.object({
  command: z.string().describe('ADB shell command to execute'),
  timeout: z
    .number()
    .optional()
    .describe(
      'ADB shell command execution timeout in milliseconds. Only include this parameter when the user explicitly requests a timeout; otherwise, omit it.',
    ),
});

const launchParamSchema = z.object({
  uri: z
    .string()
    .describe(
      'App name, package name, or URL to launch. Prioritize using the exact package name or URL the user has provided. If none provided, use the accurate app name.',
    ),
});

const terminateParamSchema = z.object({
  uri: z
    .string()
    .describe(
      'Package name or app name to terminate. Use the exact package name, e.g. com.android.settings.',
    ),
});

type RunAdbShellParam = z.infer<typeof runAdbShellParamSchema>;
type LaunchParam = z.infer<typeof launchParamSchema>;
type TerminateParam = z.infer<typeof terminateParamSchema>;

export type DeviceActionRunAdbShell = DeviceAction<RunAdbShellParam, string>;
export type DeviceActionLaunch = DeviceAction<LaunchParam, void>;
export type DeviceActionTerminate = DeviceAction<TerminateParam, void>;

type AndroidPlatformVisualActions = Pick<
  AndroidVisualActions,
  'runAdbShell' | 'launch' | 'terminate'
>;

const createPlatformActions = (
  visualActions: AndroidPlatformVisualActions,
): {
  RunAdbShell: DeviceActionRunAdbShell;
  Launch: DeviceActionLaunch;
  Terminate: DeviceActionTerminate;
} => {
  return {
    RunAdbShell: defineAction<
      typeof runAdbShellParamSchema,
      RunAdbShellParam,
      string
    >({
      name: 'RunAdbShell',
      description:
        'Execute an ADB shell command on the Android device and return the command stdout. Read the returned stdout to decide the next step; the stdout may indicate either success or failure.',
      interfaceAlias: 'runAdbShell',
      paramSchema: runAdbShellParamSchema,
      sample: {
        command: 'dumpsys window displays | grep -E "mCurrentFocus"',
      },
      call: async (param: RunAdbShellParam, context?: ExecutorContext) => {
        if (!param.command || param.command.trim() === '') {
          throw new Error('RunAdbShell requires a non-empty command parameter');
        }
        return visualActions.runAdbShell(param, context);
      },
    }),
    Launch: defineAction<typeof launchParamSchema, LaunchParam, void>({
      name: 'Launch',
      description: 'Launch an Android app or URL',
      interfaceAlias: 'launch',
      paramSchema: launchParamSchema,
      sample: {
        uri: 'com.example.app',
      },
      call: async (param) => {
        if (!param.uri || param.uri.trim() === '') {
          throw new Error('Launch requires a non-empty uri parameter');
        }
        await visualActions.launch(param.uri);
      },
    }),
    Terminate: defineAction<typeof terminateParamSchema, TerminateParam, void>({
      name: 'Terminate',
      description: 'Terminate (force-stop) an Android app by package name',
      interfaceAlias: 'terminate',
      paramSchema: terminateParamSchema,
      call: async (param) => {
        if (!param.uri || param.uri.trim() === '') {
          throw new Error('Terminate requires a non-empty uri parameter');
        }
        await visualActions.terminate(param.uri);
      },
    }),
  } as const;
};

export type DeviceActionAndroidBackButton = DeviceAction<undefined, void>;
export type DeviceActionAndroidHomeButton = DeviceAction<undefined, void>;
export type DeviceActionAndroidRecentAppsButton = DeviceAction<undefined, void>;
