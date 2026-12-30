import type { ModelTaskType } from '@/ai-model/model-adapter/types';
import type { ModelRuntime } from '@/ai-model/models';
import { resolveModelForTaskType } from '@/ai-model/models/model-fallback';
import { INTERNAL_CALL_ID_FIELD } from '@/ai-model/service-caller';
import yaml from 'js-yaml';
import type { TUserPrompt } from '../ai-model/index';
import { ScreenshotItem } from '../screenshot-item';
import Service from '../service/index';
import {
  hasPendingResourceOperation,
  waitForResourceIdle,
} from '../test-runner/engine/resource-operations';
import type { WorkflowExecutionRecord } from '../test-runner/execution-record';
// Import types and values directly from their source files to avoid circular dependency
// DO NOT import from '../index' as it creates a circular dependency:
// index.ts -> agent/index.ts -> agent/agent.ts -> index.ts
import {
  type AIUsageInfo,
  type ActionParam,
  type ActionReturn,
  type AgentAIContextKey,
  type AgentAIContexts,
  type AgentAssertResult,
  type AgentOpt,
  type AgentProgressListener,
  type AgentWaitForOpt,
  type AiActEffort,
  type AiApiName,
  type AssertOptions,
  type DeepThinkOption,
  type DeviceAction,
  ExecutionDump,
  type ExecutionRecorderItem,
  type ExecutionTask,
  type ExecutionTaskLog,
  type InsightAPI,
  type LocateOption,
  type LocateResultElement,
  type OnTaskStartTip,
  type PlanningAction,
  type QueryOptions,
  type RecordToReportOptions,
  type RecordToReportScreenshot,
  type Rect,
  type ReportActionDump,
  type ScrollParam,
  type ServiceAction,
  type ServiceExtractParam,
  type TestStatus,
  type UIContext,
} from '../types';
import type { MidsceneYamlScript } from '../yaml';
import {
  YamlExecutionOwnershipError,
  currentYamlSignal,
  enterYamlAction,
  enterYamlExecution,
  hasActiveYamlExecution,
  runInYamlExecutionContext,
} from '../yaml/execution-session';

import {
  ScriptPlayer,
  buildDetailedLocateParam,
  buildDetailedLocateParamAndRestParams,
  parseYamlScript,
} from '../yaml/index';

import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { AbstractInterface, InputStrategy } from '@/device';
import type { TaskRunner } from '@/task-runner';
import {
  isAgentAIContextKey,
  legacyContextKey,
} from '@midscene/shared/agent-tools/agent-context';
import { serializeError } from '@midscene/shared/agent-tools/error-formatter';
import {
  type ObservationArtifactAdapter,
  observationArtifactAdapterSymbol,
} from '@midscene/shared/agent-tools/observation-artifact';
import {
  type CreateOpenAIClientFn,
  type IModelConfig,
  MIDSCENE_REPLANNING_CYCLE_LIMIT,
  ModelConfigManager,
  type TIntent,
  globalConfigManager,
  globalModelConfigManager,
} from '@midscene/shared/env';
import { getDebug } from '@midscene/shared/logger';
import { assert, uuid } from '@midscene/shared/utils';
import {
  defineActionRegisterFileChooserAccept,
  defineActionSleep,
} from '../device';
import { redactActionParamForLog } from './action-param-redaction';
import { ActionReadiness, isActionReadinessError } from './action-readiness';
import { normalizeAgentOptions, withAgentDefaults } from './agent-options';
import { AgentReportManager } from './agent-report-manager';
import { normalizeAgentCacheConfig } from './cache-config';
import { FileChooserAccepter } from './file-chooser';
import { Insight } from './insight';
import { MetricsCollector, type MidsceneUsageMetrics } from './metrics';
import { AgentProgressBus } from './progress';
import { buildPlanningCacheKey } from './prompt-context';
import { normalizeRecordToReportScreenshot } from './record-to-report';
import { runReplayBook } from './replay-book-runner';
import {
  type RunGherkinScenarioOptions,
  runGherkinScenario,
} from './run-gherkin-scenario';
import { markdownToAiActPrompt } from './run-markdown';
import { TaskCache } from './task-cache';
import { TaskExecutor, locatePlanForLocate, withFileChooser } from './tasks';
import {
  type AgentTestRunnerNodeDefinition,
  commonAgentTestRunnerNodeDefinitions,
} from './test-runner-nodes';
import {
  UIObservationImpl,
  type UIObserver,
  UIObserverImpl,
  type UIObserverOption,
  uiContextFromObservationRecord,
} from './ui-observer';
import {
  type TaskTitleType,
  locateParamStr,
  paramStr,
  taskTitleStr,
  typeStr,
} from './ui-utils';
import {
  commonContextParser,
  normalizeFilePaths,
  normalizeScrollType,
} from './utils';

const debug = getDebug('agent');
const warn = getDebug('agent', { console: true });

class AgentScopedModelConfigManager extends ModelConfigManager {
  constructor(
    private readonly baseManager: ModelConfigManager,
    private readonly createOpenAIClient?: CreateOpenAIClientFn,
  ) {
    super();
  }

  override getModelConfig(intent: TIntent): IModelConfig {
    return {
      ...this.baseManager.getModelConfig(intent),
      createOpenAIClient: this.createOpenAIClient,
    };
  }
}

export type AiActOptions = ActOptions;

export type ActOptions = {
  cacheable?: boolean;
  fileChooserAccept?: string | string[];
  fileChooserAllowedDir?: string;
  effort?: AiActEffort;
  deepThink?: DeepThinkOption;
  deepLocate?: boolean;
  abortSignal?: AbortSignal;
  /**
   * Additional facts, rules, constraints, or output requirements for this AI
   * call. It overrides `aiContexts.act` and `aiContexts.default`; `''`
   * disables inherited user context for this call.
   */
  context?: string;
};

export type ReplaySelfHealing = 'step' | 'task' | false;

/** Options for executing a ReplayBook (.replay.yaml) from the current UI. */
export type ReplayOptions = Pick<AiActOptions, 'abortSignal' | 'context'> & {
  /**
   * How AI self-healing behaves when Echo localization misses or an action fails:
   * - `'step'` (default): let AI heal only the current step, then resume replay.
   * - `'task'`: hand off the entire remaining task to AI and exit replay.
   * - `false`: disable AI self-healing and fail immediately.
   */
  selfHealing?: ReplaySelfHealing;
  /** Maximum AI self-healing triggers across this replay. Omit for unlimited, use 0 to disallow self-healing. */
  selfHealingLimit?: number;
};

type AiActInternalOptions = AiActOptions & {
  _internalReportDisplay?: {
    type?: TaskTitleType;
    prompt?: string;
  };
};

type AiLocateOptions = LocateOption & { abortSignal?: AbortSignal };

/**
 * Shared input option type for input(), used consistently across
 * overload signatures and the implementation so fields don't drift.
 */
type AgentInputOption = LocateOption & {
  autoDismissKeyboard?: boolean;
  keyboardTypeDelay?: number;
  inputStrategy?: InputStrategy;
  mode?: 'replace' | 'clear' | 'typeOnly' | 'append';
};

export class Agent<InterfaceType extends AbstractInterface = AbstractInterface>
  implements InsightAPI
{
  /** Nodes this Agent class intentionally exposes to Test Runner. */
  static getTestRunnerNodeDefinitions(): readonly AgentTestRunnerNodeDefinition[] {
    return commonAgentTestRunnerNodeDefinitions;
  }

  interface: InterfaceType;

  service: Service;

  private reportManager: AgentReportManager;

  get dump(): ReportActionDump {
    return this.reportManager.dump;
  }
  set dump(value: ReportActionDump) {
    this.reportManager.dump = value;
  }
  get reportFile(): string | null | undefined {
    return this.reportManager.reportFile;
  }
  set reportFile(value: string | null | undefined) {
    this.reportManager.reportFile = value;
  }
  get reportFileName(): string | undefined {
    return this.reportManager.reportFileName;
  }
  set reportFileName(value: string | undefined) {
    this.reportManager.reportFileName = value;
  }

  /** @internal Runner snapshots retain immutable data and shared image files. */
  async _prepareForTestRunner(): Promise<void> {
    await this.reportManager._prepareForTestRunner();
  }
  async _createReportSource(scopeId: string, executionIds?: readonly string[]) {
    return this.reportManager._createReportSource(scopeId, executionIds);
  }

  /** @internal The Agent owns one report stream across root YAML invocations. */
  async _writeYamlExecutionReport(
    record: WorkflowExecutionRecord,
  ): Promise<string | undefined> {
    return this.reportManager._writeYamlExecutionReport(record);
  }

  taskExecutor: TaskExecutor;

  opts: AgentOpt;

  /**
   * If true, the agent will not perform any actions
   */
  dryMode = false;

  onTaskStartTip?: OnTaskStartTip;

  taskCache?: TaskCache;

  private readonly metricsCollector = new MetricsCollector();

  // Monotonic counter for generating unique dedup keys when a usage has no
  // request_id (e.g. estimated streaming usage).
  private usageCallCounter = 0;

  // Usage values already folded into `metricsCollector`, keyed by
  // `${taskId}:${field}` so re-emitted snapshots never double-count.
  private readonly countedUsageKeys = new Set<string>();

  // Generic progress bus: every producer (aiAct today, more later) broadcasts
  // through here. Consumers narrow by `event.scope`.
  private readonly progressBus = new AgentProgressBus();

  get onDumpUpdate():
    | ((dump: string, executionDump?: ExecutionDump) => void)
    | undefined {
    return this.reportManager.onDumpUpdate;
  }
  set onDumpUpdate(callback:
    | ((dump: string, executionDump?: ExecutionDump) => void)
    | undefined) {
    this.reportManager.onDumpUpdate = callback;
  }

  destroyed = false;

  private readonly actionReadiness?: ActionReadiness;

  modelConfigManager: ModelConfigManager;

  /**
   * Frozen page context for consistent AI operations
   */
  private frozenUIContext?: UIContext;

  /**
   * Currently active UIObserver (from startObserving). Only one observer may
   * be active at a time since frame sources are device-level singletons.
   */
  private activeObserver: UIObserverImpl | null = null;

  /** Observers own temporary frame files until their observation is disposed. */
  private ownedObservers = new Set<UIObserverImpl>();

  private get userContexts(): AgentAIContexts {
    if (!this.opts.aiContexts) {
      this.opts.aiContexts = {};
    }
    return this.opts.aiContexts;
  }

  private resolveUserContext(
    apiName: AiApiName,
    callUserContext?: string,
  ): string | undefined {
    if (callUserContext !== undefined) {
      return callUserContext;
    }

    const apiUserContext = this.opts.aiContexts?.[apiName];
    if (apiUserContext !== undefined) {
      return apiUserContext;
    }

    const defaultUserContext = this.opts.aiContexts?.default;
    if (defaultUserContext !== undefined) {
      return defaultUserContext;
    }

    return undefined;
  }

  private withUserContext<T extends { context?: string }>(
    apiName: AiApiName,
    options?: T,
  ): T | undefined {
    const resolvedUserContext = this.resolveUserContext(
      apiName,
      options?.context,
    );
    if (resolvedUserContext === undefined) {
      return options;
    }

    return {
      ...(options ?? ({} as T)),
      context: resolvedUserContext,
    };
  }

  private fullActionSpace: DeviceAction[];

  private activeFileChooserAccepter?: FileChooserAccepter;

  private activeFileChooserAllowedDir?: string;

  // @deprecated use .interface instead
  get page() {
    return this.interface;
  }

  /** Validate native model configuration at AI boundaries, not screenshot capture. */
  private assertModelFamilyForNonWeb() {
    if (
      this.interface.interfaceType !== 'puppeteer' &&
      this.interface.interfaceType !== 'playwright' &&
      this.interface.interfaceType !== 'static' &&
      this.interface.interfaceType !== 'chrome-extension-proxy' &&
      this.interface.interfaceType !== 'page-over-chrome-extension-bridge'
    ) {
      this.modelConfigManager.throwErrorIfNonVLModel();
    }
  }

  private resolveReplanningCycleLimit(planningModel: ModelRuntime): number {
    return (
      this.opts.replanningCycleLimit ??
      globalConfigManager.getEnvConfigValueAsNumber(
        MIDSCENE_REPLANNING_CYCLE_LIMIT,
      ) ??
      planningModel.adapter.planning.defaultReplanningCycleLimit
    );
  }

  private resolveModelRuntime(
    intent: TIntent,
    taskType: ModelTaskType,
  ): ModelRuntime {
    const runtime = resolveModelForTaskType(
      this.modelConfigManager,
      intent,
      taskType,
    );
    this.assertModelFamilyForNonWeb();
    return {
      ...runtime,
      onUsage: (usage) => {
        this.usageCallCounter += 1;
        // buildUsageInfo leaves intent undefined; fill it from the
        // requested role, even when its configuration falls back to default.
        const enriched = usage.intent ? usage : { ...usage, intent };
        this.consumeUsage(
          enriched,
          `callai:${usage.request_id ?? this.usageCallCounter}`,
        );
      },
    };
  }

  private createInsight(getUIContext?: () => UIContext): Insight {
    return new Insight(
      {
        createTypeQueryExecution: (...args) =>
          this.withReportOperation(() =>
            this.taskExecutor.createTypeQueryExecution(...args),
          ),
      },
      (taskType) => this.resolveModelRuntime('insight', taskType),
      (apiName, callUserContext) =>
        this.resolveUserContext(apiName, callUserContext),
      getUIContext,
    );
  }

  constructor(interfaceInstance: InterfaceType, opts?: AgentOpt) {
    this.interface = interfaceInstance;

    this.opts = withAgentDefaults(opts);
    if (this.opts.waitForActionReady !== undefined) {
      this.actionReadiness = new ActionReadiness(this.opts.waitForActionReady);
    }

    normalizeAgentOptions(this.opts, warn);

    // Explicit modelConfig is isolated from global configuration.
    // A custom client factory alone still uses the global model values.
    this.modelConfigManager = opts?.modelConfig
      ? new ModelConfigManager(opts.modelConfig, opts.createOpenAIClient)
      : opts?.createOpenAIClient
        ? new AgentScopedModelConfigManager(
            globalModelConfigManager,
            opts.createOpenAIClient,
          )
        : globalModelConfigManager;

    this.onTaskStartTip = this.opts.onTaskStartTip;

    this.service = new Service(async () => {
      return this.getUIContext();
    });

    // Process cache configuration
    const cacheConfigObj = normalizeAgentCacheConfig(opts || {});
    if (cacheConfigObj) {
      this.taskCache = new TaskCache(
        cacheConfigObj.id,
        cacheConfigObj.enabled,
        undefined, // cacheFilePath
        {
          readOnly: cacheConfigObj.readOnly,
          writeOnly: cacheConfigObj.writeOnly,
          cacheDir: cacheConfigObj.cacheDir,
        },
      );
    }

    const baseActionSpace = this.interface.actionSpace();
    const fileChooserActions = this.interface.registerFileChooserListener
      ? [
          defineActionRegisterFileChooserAccept(async (files) => {
            if (!this.activeFileChooserAccepter) {
              throw new Error(
                'RegisterFileChooserAccept can only be used while act is running',
              );
            }
            if (!this.activeFileChooserAllowedDir) {
              throw new Error(
                'RegisterFileChooserAccept requires act option fileChooserAllowedDir',
              );
            }
            await this.activeFileChooserAccepter.registerFromAllowedDir(
              files,
              this.activeFileChooserAllowedDir,
            );
          }),
        ]
      : [];
    this.fullActionSpace = [
      ...baseActionSpace,
      ...fileChooserActions,
      defineActionSleep(),
    ];

    this.taskExecutor = new TaskExecutor(this.interface, this.service, {
      getDefaultModelRuntime: () =>
        this.resolveModelRuntime('default', 'general'),
      taskCache: this.taskCache,
      onTaskStart: this.callbackOnTaskStartTip.bind(this),
      replanningCycleLimit: this.opts.replanningCycleLimit,
      waitAfterAction: this.opts.waitAfterAction,
      actionReadiness: this.actionReadiness,
      useDeviceTime: this.opts.useDeviceTime,
      getAbortSignal: () => currentYamlSignal(this),
      operationResource: this,
      actionSpace: this.fullActionSpace,
      secrets: this.opts.secrets,
      hooks: {
        getInsightModelRuntime: () =>
          this.resolveModelRuntime('insight', 'general'),
        onExecutionCreated: (runner) => {
          this.reportManager.bindRunner(runner);
        },
        onSnapshotChange: async (runner, _error, options) => {
          if (options?.abortSignal?.aborted) return;
          this.reportManager.assertRunnerCurrent(runner);
          const executionDump = runner.dump();
          this.appendExecutionDump(executionDump, runner);
          this.collectUsageMetrics(executionDump);

          // Persist report updates before notifying listeners so screenshot
          // payloads can be released from memory and serialized as references.
          this.writeOutActionDumps(executionDump);
          await this.reportManager.flushPendingWrites();
          if (options?.abortSignal?.aborted) return;
          this.reportManager.notifyDumpUpdateListeners(executionDump);
        },
        onProgress: this.progressBus.publish,
      },
    });
    this.reportManager = new AgentReportManager({
      getOptions: () => this.opts,
      getDeviceType: () => this.interface.interfaceType,
      isDestroyed: () => this.destroyed,
      isExternallyBusy: () =>
        Boolean(this.activeObserver) ||
        hasActiveYamlExecution(this) ||
        hasPendingResourceOperation(this),
    });

    Object.defineProperty(this, observationArtifactAdapterSymbol, {
      value: {
        exportRecord: async (observation) => {
          assert(
            observation instanceof UIObservationImpl,
            'Cannot export an observation that was not created by this Midscene runtime',
          );
          return observation.exportRecord();
        },
        loadRecord: (record) => {
          // CLI manifests are validated before this adapter is called. Rebuild
          // once here as a final runtime-boundary check before creating insight.
          uiContextFromObservationRecord(record);
          return new UIObservationImpl(
            record,
            this.createInsight(() => uiContextFromObservationRecord(record)),
          );
        },
      } satisfies ObservationArtifactAdapter,
    });
  }

  async getActionSpace(): Promise<DeviceAction[]> {
    return this.fullActionSpace;
  }

  private static readonly CONTEXT_RETRY_MAX = 3;
  private static readonly CONTEXT_RETRY_DELAY_MS = 1500;

  /**
   * Override in subclasses to indicate which errors are transient and should
   * trigger an automatic retry when building the UI context.
   * Returns `false` by default (no retry).
   */
  protected isRetryableContextError(_error: unknown): boolean {
    return false;
  }

  async getUIContext(action?: ServiceAction): Promise<UIContext> {
    // Screenshot capture also serves deterministic actions and does not need
    // model configuration. AI paths validate it when resolving their runtime.
    // If page context is frozen, return the frozen context for all actions
    if (this.frozenUIContext) {
      debug('Using frozen page context for action:', action);
      return this.frozenUIContext;
    }

    const maxRetries = Agent.CONTEXT_RETRY_MAX;
    for (let attempt = 0; ; attempt++) {
      try {
        return await commonContextParser(this.interface, {
          screenshotShrinkFactor: this.opts.screenshotShrinkFactor,
        });
      } catch (error) {
        if (attempt < maxRetries && this.isRetryableContextError(error)) {
          debug(
            `retryable context error (attempt ${attempt + 1}/${maxRetries}), retrying in ${Agent.CONTEXT_RETRY_DELAY_MS}ms: ${error}`,
          );
          await new Promise((resolve) =>
            setTimeout(resolve, Agent.CONTEXT_RETRY_DELAY_MS),
          );
          continue;
        }
        throw error;
      }
    }
  }

  async _snapshotContext(): Promise<UIContext> {
    return await this.getUIContext('locate');
  }

  /**
   * Start observing the screen in the background and return a fixed insight
   * surface when the observation is stopped:
   *
   * ```ts
   * const observer = await agent.startObserving();
   * await agent.act('submit the form');
   * const observation = await observer.stop();
   * await observation.assert('a success toast appeared during the process');
   * ```
   *
   * Frames come from the device's continuous frame source when available
   * (scrcpy on Android, WDA MJPEG on iOS — both opt-in; CDP screencast on
   * web) and fall back to plain screenshots otherwise. Sampling is capped at
   * 5fps, the buffer is bounded and self-thinning, decoding is deferred to
   * the end, and all buffered frames (up to `maxFrames`) are sent to
   * the model at insight time. To control token cost for long windows,
   * increase `intervalMs` or decrease `maxFrames`.
   * Awaiting `startObserving()` guarantees one baseline frame is captured
   * before your next action.
   */
  async startObserving(opt?: UIObserverOption): Promise<UIObserver> {
    this.assertReportWritable();
    // A frozen context pins perception to a single snapshot; observing a
    // window of frames contradicts that. Fail fast instead of silently
    // producing an all-identical sequence.
    assert(
      !this.frozenUIContext,
      'startObserving() cannot be used while the UI context is frozen (call unfreezePageContext() first)',
    );
    // Frame sources are device-level singletons — two concurrent observers
    // would conflict (scrcpy stream, WDA MJPEG port, CDP screencast).
    assert(
      !this.activeObserver,
      'An observation window is already active on this agent. ' +
        'Stop the existing observer first (await observer.stop()) before starting a new one.',
    );
    const observer = new UIObserverImpl(
      {
        openFrameSource: async () =>
          (await this.interface.openFrameSource?.()) ?? undefined,
        // Fallback single-frame capture. Deliberately bypasses getUIContext so
        // the observation loop never pollutes the TaskRunner context cache.
        captureRawScreenshot: () => this.interface.screenshotBase64(),
        capturePreparedRepresentative: () => this.getUIContext('assert'),
        createInsight: (record) =>
          this.createInsight(() => uiContextFromObservationRecord(record)),
        onStopped: () => {
          if (this.activeObserver === observer) {
            this.activeObserver = null;
          }
        },
        onDisposed: () => this.ownedObservers.delete(observer),
        screenshotShrinkFactor: this.opts.screenshotShrinkFactor,
      },
      opt,
    );
    // Mark as active BEFORE the async start() so concurrent calls hit the
    // assert guard above. If start() throws, clear the reference below.
    this.activeObserver = observer;
    this.ownedObservers.add(observer);
    try {
      await observer.start();
    } catch (error) {
      this.activeObserver = null;
      this.ownedObservers.delete(observer);
      await observer.dispose().catch((disposeError) => {
        debug(`error disposing failed observer start: ${disposeError}`);
      });
      throw error;
    }
    return observer;
  }

  /**
   * @deprecated Use `setAIContext('act', context)` instead.
   */
  async setAIActionContext(prompt: string) {
    warn(
      'setAIActionContext() is deprecated; use setAIContext("act", context) instead.',
    );
    this.setAIContext('aiAct', prompt);
  }

  /**
   * @deprecated Use `setAIContext('act', context)` instead.
   */
  async setAIActContext(prompt: string) {
    warn(
      'setAIActContext() is deprecated; use setAIContext("act", context) instead.',
    );
    this.setAIContext('aiAct', prompt);
  }

  /**
   * Set Agent-level AI guidance. Use `default` as the shared fallback for all
   * AI-powered APIs, or an API name to override that fallback for the API.
   * API-specific values are not automatically merged with `default`.
   * Passing `undefined` removes the selected value; an API then falls back to
   * `default`, while removing `default` disables the shared fallback. Passing
   * `''` keeps an explicit empty value and therefore prevents an API from using
   * `default`.
   */
  setAIContext(
    target: AgentAIContextKey,
    userContext: string | undefined,
  ): void {
    if (!isAgentAIContextKey(target)) {
      throw new TypeError(`Unknown Agent context key: ${String(target)}`);
    }
    if (userContext !== undefined && typeof userContext !== 'string') {
      throw new TypeError('Agent context must be a string or undefined');
    }

    target = legacyContextKey(target);
    this.userContexts[target] = userContext;

    if (target === 'aiAct') {
      if (userContext === undefined) {
        this.opts.aiActContext = undefined;
        this.opts.aiActionContext = undefined;
      } else {
        this.opts.aiActContext = userContext;
        this.opts.aiActionContext = userContext;
      }
    }
  }

  private assertReportWritable(): void {
    this.reportManager.assertReportWritable();
  }

  private async withReportOperation<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.reportManager.withReportOperation(operation);
  }

  /**
   * Finalize the preceding report and reset execution records for a new report.
   * Historical artifacts are retained; this Agent and its device stay connected.
   * Await this method before executing again. Concurrent resets share one reset.
   */
  async resetDump(): Promise<ReportActionDump> {
    return this.reportManager.resetDump();
  }

  /**
   * Seal the current report and release its in-memory records without
   * disconnecting the device. Export in-memory data before calling this method.
   * Repeated calls return the same result and never rewrite published artifacts.
   */
  async finalizeReport(): Promise<string | undefined> {
    return this.reportManager.finalizeReport();
  }

  appendExecutionDump(execution: ExecutionDump, runner?: TaskRunner) {
    this.reportManager.appendExecutionDump(execution, runner);
  }

  /**
   * Fold any not-yet-counted task usage from an execution dump into the
   * instance metrics. Snapshots are re-emitted as tasks progress, so each
   * usage value is keyed by `${taskId}:${field}` and counted at most once.
   */
  private collectUsageMetrics(execution: ExecutionDump) {
    for (const task of execution.tasks) {
      this.consumeUsage(task.usage, `${task.taskId}:usage`);
      this.consumeUsage(task.searchAreaUsage, `${task.taskId}:searchAreaUsage`);
    }
  }

  private consumeUsage(usage: AIUsageInfo | undefined, key: string) {
    if (!usage) {
      return;
    }
    // Dedup key priority:
    // 1. request_id — provider-issued, stable across onUsage and task dump paths
    // 2. INTERNAL_CALL_ID_FIELD — callGenerativeAI-generated internal id, covers
    //    providers that don't return a request_id
    // 3. caller-provided key (taskId:field or callai:counter)
    let dedupKey: string;
    if (usage.request_id) {
      dedupKey = `req:${usage.request_id}`;
    } else if ((usage as any)[INTERNAL_CALL_ID_FIELD]) {
      dedupKey = `int:${(usage as any)[INTERNAL_CALL_ID_FIELD]}`;
    } else {
      dedupKey = key;
    }
    if (this.countedUsageKeys.has(dedupKey)) {
      return;
    }
    this.countedUsageKeys.add(dedupKey);
    this.metricsCollector.add(usage);
    if (this.opts.onLLMUsage) {
      try {
        this.opts.onLLMUsage(usage);
      } catch (error) {
        warn(`onLLMUsage listener threw, ignoring: ${error}`);
      }
    }
  }

  /**
   * Aggregated LLM usage accumulated by this agent since it was created.
   */
  get metrics(): MidsceneUsageMetrics {
    return this.metricsCollector.snapshot();
  }

  dumpDataString(opt?: { inlineScreenshots?: boolean }) {
    return this.reportManager.dumpDataString(opt);
  }

  reportHTMLString(opt?: { inlineScreenshots?: boolean }) {
    return this.reportManager.reportHTMLString(() => this.dumpDataString(opt));
  }

  writeOutActionDumps(executionDump?: ExecutionDump) {
    this.reportManager.writeOutActionDumps(executionDump);
  }

  /** Persist current report data without disposing this Agent or its device. */
  async flushReport(): Promise<string | undefined> {
    return this.reportManager.flushReport();
  }

  private async callbackOnTaskStartTip(task: ExecutionTask) {
    const param = paramStr(task);
    const tip = param ? `${typeStr(task)} - ${param}` : typeStr(task);

    if (this.onTaskStartTip) {
      await this.onTaskStartTip(tip);
    }
  }

  wrapActionInActionSpace<T extends DeviceAction>(
    name: string,
  ): (param: ActionParam<T>) => Promise<ActionReturn<T>> {
    return async (param: ActionParam<T>) => {
      return await this.callActionInActionSpace<ActionReturn<T>>(name, param);
    };
  }

  async callActionInActionSpace<T = any>(
    type: string,
    opt?: T, // and all other action params
    abortSignal?: AbortSignal,
  ) {
    return this.withReportOperation(() =>
      this.executeActionInActionSpace<T>(type, opt, abortSignal),
    );
  }

  private async executeActionInActionSpace<T>(
    type: string,
    opt?: T,
    abortSignal?: AbortSignal,
  ) {
    debug(
      'callActionInActionSpace',
      type,
      ',',
      redactActionParamForLog(type, opt),
    );

    const clonedActionParam =
      opt && typeof opt === 'object' && !Array.isArray(opt)
        ? { ...opt }
        : opt || {};

    const actionPlan: PlanningAction<T> = {
      type: type as any,
      // Planning resolves locate/from/to in place. Keep the caller's inputs
      // intact so YAML and Test execution facts retain the original prompts.
      param: clonedActionParam as any,
      thought: '',
    };
    debug('actionPlan', {
      ...actionPlan,
      param: redactActionParamForLog(type, actionPlan.param),
    }); // , ', in which the locateParam is', locateParam);

    const plans: PlanningAction[] = [actionPlan].filter(
      Boolean,
    ) as PlanningAction[];

    const title = taskTitleStr(
      type as any,
      locateParamStr((opt as any)?.locate || {}),
    );

    const locate = () => this.resolveModelRuntime('locate', 'locate');
    const planning = () => this.resolveModelRuntime('planning', 'planning');
    const { output } = await this.taskExecutor.runPlans(
      title,
      plans,
      planning,
      locate,
      { abortSignal: abortSignal ?? currentYamlSignal(this) },
    );
    return output;
  }

  async tap(locatePrompt: TUserPrompt, opt?: LocateOption): Promise<void> {
    await this.withReportOperation(async () => {
      assert(locatePrompt, 'missing locate prompt for tap');

      const detailedLocateParam = buildDetailedLocateParam(
        locatePrompt,
        this.withUserContext('aiTap', opt),
      );

      const fileChooserAccept = opt?.fileChooserAccept
        ? this.normalizeFileInput(opt.fileChooserAccept)
        : undefined;

      await withFileChooser(this.interface, fileChooserAccept, async () => {
        await this.callActionInActionSpace('Tap', {
          locate: detailedLocateParam,
        });
      });
    });
  }

  async rightClick(
    locatePrompt: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for right click');

    const detailedLocateParam = buildDetailedLocateParam(
      locatePrompt,
      this.withUserContext('aiRightClick', opt),
    );

    await this.callActionInActionSpace('RightClick', {
      locate: detailedLocateParam,
    });
  }

  /**
   * Locate an element and click it with the middle mouse button.
   * Requires a device with the MiddleClick action (Web or Computer).
   * @param locatePrompt Description or locator of the target element.
   * @param opt Locator options; per-call context overrides Agent context.
   */
  async middleClick(
    locatePrompt: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for middle click');

    const detailedLocateParam = buildDetailedLocateParam(
      locatePrompt,
      this.withUserContext('aiMiddleClick', opt),
    );

    await this.callActionInActionSpace('MiddleClick', {
      locate: detailedLocateParam,
    });
  }

  async doubleClick(
    locatePrompt: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for double click');

    const detailedLocateParam = buildDetailedLocateParam(
      locatePrompt,
      this.withUserContext('aiDoubleClick', opt),
    );

    await this.callActionInActionSpace('DoubleClick', {
      locate: detailedLocateParam,
    });
  }

  async hover(locatePrompt: TUserPrompt, opt?: LocateOption): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for hover');

    const detailedLocateParam = buildDetailedLocateParam(
      locatePrompt,
      this.withUserContext('aiHover', opt),
    );

    await this.callActionInActionSpace('Hover', {
      locate: detailedLocateParam,
    });
  }

  // New signature, always use locatePrompt as the first param
  async input(
    locatePrompt: TUserPrompt,
    opt: AgentInputOption & { value: string | number },
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use input(locatePrompt, opt) instead where opt contains the value
   */
  async input(
    value: string | number,
    locatePrompt: TUserPrompt,
    opt?: AgentInputOption,
  ): Promise<void>;

  async input(...args: Parameters<Agent['executeInput']>) {
    return this.executeInput(...args);
  }

  async aiInput(
    locatePrompt: TUserPrompt,
    opt: AgentInputOption & { value: string | number },
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use input(locatePrompt, opt) instead where opt contains the value
   */
  async aiInput(
    value: string | number,
    locatePrompt: TUserPrompt,
    opt?: AgentInputOption,
  ): Promise<void>;

  async aiInput(...args: Parameters<Agent['executeInput']>) {
    return this.executeInput(...args);
  }

  private async executeInput(
    locatePromptOrValue: TUserPrompt | string | number,
    locatePromptOrOpt:
      | TUserPrompt
      | (AgentInputOption & { value: string | number })
      | undefined,
    optOrUndefined?: AgentInputOption,
  ) {
    let value: string | number;
    let locatePrompt: TUserPrompt;
    let opt: (AgentInputOption & { value: string | number }) | undefined;

    // Check if using new signature (first param is locatePrompt, second has value)
    if (
      typeof locatePromptOrOpt === 'object' &&
      locatePromptOrOpt !== null &&
      'value' in locatePromptOrOpt
    ) {
      // New signature: aiInput(locatePrompt, opt)
      locatePrompt = locatePromptOrValue as TUserPrompt;
      const optWithValue = locatePromptOrOpt as AgentInputOption & {
        value: string | number;
      };
      value = optWithValue.value;
      opt = optWithValue;
    } else {
      // Legacy signature: aiInput(value, locatePrompt, opt)
      value = locatePromptOrValue as string | number;
      locatePrompt = locatePromptOrOpt as TUserPrompt;
      opt = {
        ...optOrUndefined,
        value,
      };
    }

    assert(
      typeof value === 'string' || typeof value === 'number',
      'input value must be a string or number, use empty string if you want to clear the input',
    );
    assert(locatePrompt, 'missing locate prompt for input');

    const { locateParam, restParams } = buildDetailedLocateParamAndRestParams(
      locatePrompt,
      this.withUserContext('aiInput', opt),
    );

    // Convert value to string to ensure consistency
    const stringValue = typeof value === 'number' ? String(value) : value;

    // backward compat: convert deprecated 'append' to 'typeOnly'
    const mode = opt?.mode === 'append' ? 'typeOnly' : opt?.mode;

    await this.callActionInActionSpace('Input', {
      ...restParams,
      // Keep placeholders intact in the action plan and report. TaskBuilder
      // resolves secrets only for the execution parameter.
      value: stringValue,
      locate: locateParam,
      mode,
    });
  }

  // New signature
  async keyboardPress(
    locatePrompt: TUserPrompt | undefined,
    opt: LocateOption & { keyName: string },
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use keyboardPress(locatePrompt, opt) instead where opt contains the keyName
   */
  async keyboardPress(
    keyName: string,
    locatePrompt?: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void>;

  async keyboardPress(...args: Parameters<Agent['executeKeyboardPress']>) {
    return this.executeKeyboardPress(...args);
  }

  async aiKeyboardPress(
    locatePrompt: TUserPrompt | undefined,
    opt: LocateOption & { keyName: string },
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use keyboardPress(locatePrompt, opt) instead where opt contains the keyName
   */
  async aiKeyboardPress(
    keyName: string,
    locatePrompt?: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void>;

  async aiKeyboardPress(...args: Parameters<Agent['executeKeyboardPress']>) {
    return this.executeKeyboardPress(...args);
  }

  private async executeKeyboardPress(
    locatePromptOrKeyName: TUserPrompt | string | undefined,
    locatePromptOrOpt:
      | TUserPrompt
      | (LocateOption & { keyName: string })
      | undefined,
    optOrUndefined?: LocateOption,
  ) {
    let keyName: string;
    let locatePrompt: TUserPrompt | undefined;
    let opt: (LocateOption & { keyName: string }) | undefined;

    // Check if using new signature (first param is locatePrompt, second has keyName)
    if (
      typeof locatePromptOrOpt === 'object' &&
      locatePromptOrOpt !== null &&
      'keyName' in locatePromptOrOpt
    ) {
      // New signature: aiKeyboardPress(locatePrompt, opt)
      locatePrompt = locatePromptOrKeyName as TUserPrompt;
      opt = locatePromptOrOpt as LocateOption & {
        keyName: string;
      };
    } else {
      // Legacy signature: aiKeyboardPress(keyName, locatePrompt, opt)
      keyName = locatePromptOrKeyName as string;
      locatePrompt = locatePromptOrOpt as TUserPrompt | undefined;
      opt = {
        ...(optOrUndefined || {}),
        keyName,
      };
    }

    assert(opt?.keyName, 'missing keyName for keyboard press');

    const { locateParam, restParams } = buildDetailedLocateParamAndRestParams(
      locatePrompt || '',
      this.withUserContext('aiKeyboardPress', opt),
    );

    await this.callActionInActionSpace('KeyboardPress', {
      ...restParams,
      locate: locateParam,
    });
  }

  // New signature
  async scroll(
    locatePrompt: TUserPrompt | undefined,
    opt: LocateOption & ScrollParam,
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use scroll(locatePrompt, opt) instead where opt contains the scroll parameters
   */
  async scroll(
    scrollParam: ScrollParam,
    locatePrompt?: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void>;

  async scroll(...args: Parameters<Agent['executeScroll']>) {
    return this.executeScroll(...args);
  }

  async aiScroll(
    locatePrompt: TUserPrompt | undefined,
    opt: LocateOption & ScrollParam,
  ): Promise<void>;

  // Legacy signature - deprecated
  /**
   * @deprecated Use scroll(locatePrompt, opt) instead where opt contains the scroll parameters
   */
  async aiScroll(
    scrollParam: ScrollParam,
    locatePrompt?: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void>;

  async aiScroll(...args: Parameters<Agent['executeScroll']>) {
    return this.executeScroll(...args);
  }

  private async executeScroll(
    locatePromptOrScrollParam: TUserPrompt | ScrollParam | undefined,
    locatePromptOrOpt: TUserPrompt | (LocateOption & ScrollParam) | undefined,
    optOrUndefined?: LocateOption,
  ) {
    let scrollParam: ScrollParam;
    let locatePrompt: TUserPrompt | undefined;
    let opt: LocateOption | undefined;

    const isLocatePromptLike = (value: unknown): value is TUserPrompt => {
      if (
        typeof value === 'string' ||
        typeof value === 'undefined' ||
        value === null
      ) {
        return true;
      }

      return typeof value === 'object' && value !== null && 'prompt' in value;
    };

    // Check if using new signature (first param is locatePrompt, second is options)
    if (
      isLocatePromptLike(locatePromptOrScrollParam) &&
      typeof locatePromptOrOpt === 'object' &&
      locatePromptOrOpt !== null
    ) {
      // New signature: aiScroll(locatePrompt, opt)
      locatePrompt = locatePromptOrScrollParam as TUserPrompt;
      opt = locatePromptOrOpt as LocateOption & ScrollParam;
    } else {
      // Legacy signature: aiScroll(scrollParam, locatePrompt, opt)
      scrollParam = locatePromptOrScrollParam as ScrollParam;
      locatePrompt = locatePromptOrOpt as TUserPrompt | undefined;
      opt = {
        ...(optOrUndefined || {}),
        ...(scrollParam || {}),
      };
    }

    if (opt) {
      const normalizedScrollType = normalizeScrollType(
        (opt as ScrollParam).scrollType,
      );

      if (normalizedScrollType !== (opt as ScrollParam).scrollType) {
        (opt as ScrollParam) = {
          ...(opt || {}),
          scrollType: normalizedScrollType as ScrollParam['scrollType'],
        };
      }
    }

    const { locateParam, restParams } = buildDetailedLocateParamAndRestParams(
      locatePrompt || '',
      this.withUserContext('aiScroll', opt),
    );

    await this.callActionInActionSpace('Scroll', {
      ...restParams,
      locate: locateParam,
    });
  }

  async pinch(
    locatePrompt: TUserPrompt | undefined,
    opt: LocateOption & {
      direction: 'in' | 'out';
      distance?: number;
      duration?: number;
    },
  ): Promise<void> {
    const { locateParam, restParams } = buildDetailedLocateParamAndRestParams(
      locatePrompt || '',
      this.withUserContext('aiPinch', opt),
    );

    await this.callActionInActionSpace('Pinch', {
      ...restParams,
      locate: locateParam,
    });
  }

  async longPress(
    locatePrompt: TUserPrompt,
    opt?: LocateOption & { duration?: number },
  ): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for long press');

    const { locateParam, restParams } = buildDetailedLocateParamAndRestParams(
      locatePrompt,
      this.withUserContext('aiLongPress', opt),
    );

    await this.callActionInActionSpace('LongPress', {
      ...restParams,
      locate: locateParam,
    });
  }

  async clearInput(
    locatePrompt: TUserPrompt,
    opt?: LocateOption,
  ): Promise<void> {
    assert(locatePrompt, 'missing locate prompt for clear input');

    const detailedLocateParam = buildDetailedLocateParam(
      locatePrompt,
      this.withUserContext('aiClearInput', opt),
    );

    await this.callActionInActionSpace('ClearInput', {
      locate: detailedLocateParam,
    });
  }

  async act(
    taskPrompt: TUserPrompt,
    opt?: ActOptions,
  ): Promise<string | undefined> {
    return this.withReportOperation(() => this.executeAiAct(taskPrompt, opt));
  }

  /** Replay a ReplayBook (.replay.yaml) from the current UI. Relative paths resolve from process.cwd(). */
  async _replay(
    replayBookPath: string,
    options: ReplayOptions = {},
  ): Promise<void> {
    const { selfHealing = 'step', selfHealingLimit } = options;
    if (
      selfHealing !== 'step' &&
      selfHealing !== 'task' &&
      selfHealing !== false
    ) {
      throw new Error('Invalid selfHealing: expected step, task, or false');
    }
    if (
      selfHealingLimit !== undefined &&
      (!Number.isSafeInteger(selfHealingLimit) || selfHealingLimit < 0)
    ) {
      throw new Error('selfHealingLimit must be a non-negative integer');
    }
    const replayLocateModel =
      this.modelConfigManager.getModelConfig('replay-locate');
    if (replayLocateModel.modelFamily !== 'midscene-echo') {
      throw new Error(
        'Replay requires MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY=midscene-echo',
      );
    }
    if (
      replayLocateModel.authMode &&
      replayLocateModel.authMode !== 'api-key'
    ) {
      throw new Error('Echo only supports API key authentication');
    }
    await this.withReportOperation(() =>
      runReplayBook(replayBookPath, options, {
        actionSpace: this.fullActionSpace,
        taskExecutor: this.taskExecutor,
        replayLocateModel,
        onReplayUsage: (usage) => {
          this.usageCallCounter += 1;
          this.consumeUsage(
            usage,
            `callai:${usage.request_id ?? this.usageCallCounter}`,
          );
        },
        getPlanningModel: () =>
          this.resolveModelRuntime('planning', 'planning'),
        getLocateModel: () => this.resolveModelRuntime('locate', 'locate'),
        getUserContext: () => this.resolveUserContext('aiAct', options.context),
        getReplanningCycleLimit: (planning) =>
          this.resolveReplanningCycleLimit(planning),
      }),
    );
  }

  private async executeAiAct(
    taskPrompt: TUserPrompt,
    opt?: ActOptions,
  ): Promise<string | undefined> {
    const internalOptions = opt as AiActInternalOptions | undefined;
    const internalReportDisplay = internalOptions?._internalReportDisplay;
    const taskPromptText =
      typeof taskPrompt === 'string' ? taskPrompt : taskPrompt.prompt;
    const reportPrompt = internalReportDisplay?.prompt || taskPromptText;
    const fileChooserAccept = opt?.fileChooserAccept
      ? this.normalizeFileInput(opt.fileChooserAccept)
      : undefined;

    const abortSignal = opt?.abortSignal;
    if (abortSignal?.aborted) {
      throw new Error(
        `act aborted: ${abortSignal.reason || 'signal already aborted'}`,
      );
    }

    const runAiAct = async () => {
      const planningModel = this.resolveModelRuntime('planning', 'planning');
      const locateModel = this.resolveModelRuntime('locate', 'locate');
      const userContext = this.resolveUserContext('aiAct', opt?.context);
      // Resolve the public planning controls at the API boundary. Internal
      // aiAct plumbing only uses effort from this point onward. The explicit
      // effort option takes precedence over deepThink when both are provided.
      const effort: AiActEffort = (() => {
        const resolvedEffort =
          opt?.effort ?? (opt?.deepThink === true ? 'deepThink' : 'balance');

        if (opt?.effort !== undefined && opt.deepThink !== undefined) {
          warn(
            'When both "effort" and "deepThink" are provided, "effort" takes precedence.',
          );
        }

        if (
          resolvedEffort === 'fast' &&
          planningModel.adapter.planning.kind === 'custom'
        ) {
          throw new Error(
            `The "fast" act effort is not supported with custom planning adapters (modelFamily: ${planningModel.config.modelFamily ?? 'unknown'}).`,
          );
        }

        if (
          resolvedEffort === 'deepThink' &&
          planningModel.adapter.planning.kind === 'custom'
        ) {
          warn(
            `The "deepThink" act effort is not supported with custom planning adapters (modelFamily: ${planningModel.config.modelFamily ?? 'unknown'}). It will be ignored.`,
          );
          return 'balance';
        }

        return resolvedEffort;
      })();

      let deepLocate = opt?.deepLocate;
      if (
        deepLocate &&
        !planningModel.adapter.planning.supportsActionDeepLocate
      ) {
        warn(
          `The "deepLocate" option is not supported for act with the current planning adapter (modelFamily: ${planningModel.config.modelFamily ?? 'unknown'}). It will be ignored.`,
        );
        deepLocate = false;
      }

      // Without planning cache support, the generated action sequence may change
      // between runs. Disable locate caching for those actions too, keeping one
      // consistent cache policy for the entire aiAct instead of partial reuse.
      const aiActCacheable = planningModel.adapter.planning.cacheEnabled
        ? opt?.cacheable
        : false;
      const replanningCycleLimit =
        this.resolveReplanningCycleLimit(planningModel);
      const cachePrompt =
        this.taskCache && aiActCacheable !== false
          ? buildPlanningCacheKey(taskPrompt, userContext)
          : undefined;
      const matchedCache =
        cachePrompt !== undefined
          ? this.taskCache?.matchPlanCache(cachePrompt)
          : undefined;
      let cachedYamlFailed = false;
      if (
        matchedCache?.cacheUsable &&
        this.taskCache?.isCacheResultUsed &&
        matchedCache.cacheContent?.yamlWorkflow?.trim()
      ) {
        const yaml = matchedCache.cacheContent.yamlWorkflow;
        try {
          // log into report file
          await this.taskExecutor.loadYamlFlowAsPlanning(
            taskPrompt,
            yaml,
            internalReportDisplay,
          );

          debug('matched cache, will call .runYaml to run the action');
          await runInYamlExecutionContext(async () => {
            const replay = enterYamlExecution(this);
            const leaveAction = abortSignal
              ? enterYamlAction(this, abortSignal)
              : undefined;
            try {
              await this.runYaml(yaml);
            } finally {
              leaveAction?.();
              replay.finish();
            }
          });
          return;
        } catch (error) {
          if (
            error instanceof YamlExecutionOwnershipError ||
            isActionReadinessError(error)
          )
            throw error;
          abortSignal?.throwIfAborted();
          cachedYamlFailed = true;
          warn(
            `cached act plan failed, will replan and disable the stale cache: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      // If cache matched but is not executable, fall through to normal execution
      const { output: actionOutput } = await this.taskExecutor.action(
        taskPrompt,
        planningModel,
        locateModel,
        userContext,
        aiActCacheable,
        replanningCycleLimit,
        effort,
        undefined,
        deepLocate,
        abortSignal,
        internalReportDisplay,
      );

      // update cache
      if (this.taskCache && cachePrompt !== undefined) {
        const yamlFlow = cachedYamlFailed ? [] : actionOutput?.yamlFlow;

        if (!cachedYamlFailed && !yamlFlow?.length) {
          return actionOutput?.output;
        }

        const yamlFlowToCache = yamlFlow ?? [];
        const yamlContent: MidsceneYamlScript = {
          tasks: [
            {
              name: reportPrompt,
              flow: yamlFlowToCache,
            },
          ],
        };
        const yamlFlowStr = yaml.dump(yamlContent, { noCompatMode: true });
        this.taskCache.updateOrAppendCacheRecord(
          {
            type: 'plan',
            prompt: cachePrompt,
            yamlWorkflow: yamlFlowStr,
          },
          matchedCache,
        );
      }

      return actionOutput?.output;
    };

    const fileChooserAccepter = this.interface.registerFileChooserListener
      ? new FileChooserAccepter(this.interface)
      : undefined;
    this.activeFileChooserAccepter = fileChooserAccepter;
    this.activeFileChooserAllowedDir = opt?.fileChooserAllowedDir
      ? resolve(opt.fileChooserAllowedDir)
      : undefined;
    let aiActError: { error: unknown } | undefined;
    let fileChooserHandlingError: Error | undefined;
    let result: string | undefined;
    try {
      if (fileChooserAccept?.length) {
        if (!fileChooserAccepter) {
          throw new Error(
            `File upload is not supported on ${this.interface.interfaceType}`,
          );
        }
        await fileChooserAccepter.register(fileChooserAccept);
      }
      result = await runAiAct();
    } catch (error) {
      aiActError = { error };
    } finally {
      this.activeFileChooserAccepter = undefined;
      this.activeFileChooserAllowedDir = undefined;
      try {
        fileChooserHandlingError = await fileChooserAccepter?.clear();
      } catch (error) {
        warn(`Failed to clear file chooser registration: ${error}`);
      }
    }

    if (aiActError) {
      throw aiActError.error;
    }
    if (fileChooserHandlingError) {
      throw fileChooserHandlingError;
    }
    return result;
  }

  async runMarkdown(
    markdownPath: string,
    opt?: ActOptions,
  ): Promise<string | undefined> {
    return this.withReportOperation(() =>
      this.executeMarkdown(markdownPath, opt),
    );
  }

  private async executeMarkdown(
    markdownPath: string,
    opt?: ActOptions,
  ): Promise<string | undefined> {
    const markdown = await readFile(markdownPath, 'utf-8');
    const { prompt } = await markdownToAiActPrompt(markdown, markdownPath);
    return this.aiAct(prompt, {
      ...opt,
      _internalReportDisplay: {
        type: 'Markdown',
        prompt: basename(markdownPath),
      },
    } as AiActOptions);
  }

  async runGherkinScenario(
    scenarioText: string,
    opt?: RunGherkinScenarioOptions,
  ): Promise<void> {
    return this.withReportOperation(() =>
      runGherkinScenario(this, scenarioText, opt),
    );
  }

  /**
   * @deprecated Use {@link Agent.act} instead.
   */
  async aiAction(taskPrompt: TUserPrompt, opt?: AiActOptions) {
    return this.aiAct(taskPrompt, opt);
  }

  async query<ReturnType = any>(
    demand: ServiceExtractParam,
    opt?: QueryOptions,
  ): Promise<ReturnType> {
    return this.createInsight().query<ReturnType>(demand, opt);
  }

  async boolean(prompt: TUserPrompt, opt?: QueryOptions): Promise<boolean> {
    return this.createInsight().boolean(prompt, opt);
  }

  async number(prompt: TUserPrompt, opt?: QueryOptions): Promise<number> {
    return this.createInsight().number(prompt, opt);
  }

  async string(prompt: TUserPrompt, opt?: QueryOptions): Promise<string> {
    return this.createInsight().string(prompt, opt);
  }

  async ask(prompt: TUserPrompt, opt?: QueryOptions): Promise<string> {
    return this.createInsight().ask(prompt, opt);
  }

  /**
   * Locate a target in screenshot coordinates. Preserve the model-provided rect
   * when available; otherwise, generate an approximate 8x8 compatibility box.
   * Do not rely on rect for strict element boundaries. Prefer center for the target.
   */
  async locate(prompt: TUserPrompt, opt?: AiLocateOptions) {
    opt?.abortSignal?.throwIfAborted();
    return this.withReportOperation(() => this.executeLocate(prompt, opt));
  }

  private async executeLocate(prompt: TUserPrompt, opt?: AiLocateOptions) {
    const locateParam = buildDetailedLocateParam(
      prompt,
      this.withUserContext('aiLocate', opt),
    );
    assert(locateParam, 'cannot get locate param for locate');
    const locatePlan = locatePlanForLocate(locateParam);
    const plans = [locatePlan];
    const locateModel = this.resolveModelRuntime('locate', 'locate');
    const planningModel = this.resolveModelRuntime('planning', 'planning');

    const { output } = await this.taskExecutor.runPlans(
      taskTitleStr('Locate', locateParamStr(locateParam)),
      plans,
      planningModel,
      locateModel,
      { uiContext: opt?.uiContext, abortSignal: opt?.abortSignal },
    );

    const { element } = output;

    return {
      rect: element
        ? (element.rect ?? {
            left: Math.max(element.center[0] - 3.5, 0),
            top: Math.max(element.center[1] - 3.5, 0),
            width: 8,
            height: 8,
          })
        : undefined,
      center: element?.center,
      dpr: element?.dpr,
    } as Pick<LocateResultElement, 'center' | 'dpr'> & {
      rect: Rect;
    };
  }

  async assert(
    assertion: TUserPrompt,
    msg?: string,
    opt?: AssertOptions,
  ): Promise<AgentAssertResult | undefined> {
    return this.createInsight().assert(assertion, msg, opt);
  }

  async waitFor(assertion: TUserPrompt, opt?: AgentWaitForOpt) {
    const modelRuntime = this.resolveModelRuntime('insight', 'boolean');
    const { context: userContext, ...options } =
      this.withUserContext('aiWaitFor', opt) ?? {};
    await this.withReportOperation(() =>
      this.taskExecutor.waitFor(
        assertion,
        {
          ...options,
          ...(userContext !== undefined ? { userContext } : {}),
          timeoutMs: options?.timeoutMs || 15 * 1000,
          checkIntervalMs: options?.checkIntervalMs || 3 * 1000,
        },
        modelRuntime,
      ),
    );
  }

  // Compatibility methods forward dynamically so subclasses can override the short API.
  aiAct(...args: Parameters<typeof this.act>) {
    return this.act(...args);
  }

  aiTap(...args: Parameters<typeof this.tap>) {
    return this.tap(...args);
  }

  aiRightClick(...args: Parameters<typeof this.rightClick>) {
    return this.rightClick(...args);
  }

  aiMiddleClick(...args: Parameters<typeof this.middleClick>) {
    return this.middleClick(...args);
  }

  aiDoubleClick(...args: Parameters<typeof this.doubleClick>) {
    return this.doubleClick(...args);
  }

  aiHover(...args: Parameters<typeof this.hover>) {
    return this.hover(...args);
  }

  aiPinch(...args: Parameters<typeof this.pinch>) {
    return this.pinch(...args);
  }

  aiLongPress(...args: Parameters<typeof this.longPress>) {
    return this.longPress(...args);
  }

  aiClearInput(...args: Parameters<typeof this.clearInput>) {
    return this.clearInput(...args);
  }

  aiLocate(...args: Parameters<typeof this.locate>) {
    return this.locate(...args);
  }

  async aiQuery<ReturnType = any>(
    demand: ServiceExtractParam,
    opt?: QueryOptions,
  ): Promise<ReturnType> {
    return this.query<ReturnType>(demand, opt);
  }

  aiBoolean(...args: Parameters<typeof this.boolean>) {
    return this.boolean(...args);
  }

  aiNumber(...args: Parameters<typeof this.number>) {
    return this.number(...args);
  }

  aiString(...args: Parameters<typeof this.string>) {
    return this.string(...args);
  }

  aiAsk(...args: Parameters<typeof this.ask>) {
    return this.ask(...args);
  }

  aiAssert(...args: Parameters<typeof this.assert>) {
    return this.assert(...args);
  }

  aiWaitFor(...args: Parameters<typeof this.waitFor>) {
    return this.waitFor(...args);
  }

  async ai(...args: Parameters<typeof this.aiAct>) {
    return this.aiAct(...args);
  }

  async runYaml(
    yamlScriptContent: string,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{
    result: Record<string, any>;
  }> {
    return this.withReportOperation(() =>
      this.executeYaml(yamlScriptContent, options),
    );
  }

  private async executeYaml(
    yamlScriptContent: string,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{ result: Record<string, any> }> {
    if (this.destroyed)
      throw new Error('Cannot run YAML using a destroyed Agent.');
    const script = parseYamlScript(yamlScriptContent, 'yaml');
    const player = new ScriptPlayer(
      script,
      async () => {
        return { agent: this, freeFn: [] };
      },
      undefined,
      undefined,
      options?.abortSignal,
    );
    await player.run();

    if (player.status === 'error') {
      const readinessFailure = player.taskStatusList.find((task) =>
        isActionReadinessError(task.error),
      );
      if (readinessFailure) throw readinessFailure.error;
      const errors = player.taskStatusList
        .filter((task) => task.status === 'error')
        .map((task) => {
          return `task - ${task.name}: ${task.error?.message}`;
        })
        .join('\n');
      throw new Error(`Error(s) occurred in running yaml script:\n${errors}`);
    }

    return {
      result: player.result,
    };
  }

  async evaluateJavaScript(script: string) {
    assert(
      this.interface.evaluateJavaScript,
      'evaluateJavaScript is not supported in current agent',
    );
    return this.withReportOperation(() =>
      this.interface.evaluateJavaScript!(script),
    );
  }

  /**
   * Add a dump update listener
   * @param listener Listener function
   * @returns A remove function that can be called to remove this listener
   */
  addDumpUpdateListener(
    listener: (dump: string, executionDump?: ExecutionDump) => void,
  ): () => void {
    return this.reportManager.addDumpUpdateListener(listener);
  }

  /** Remove a dump update listener. */
  removeDumpUpdateListener(
    listener: (dump: string, executionDump?: ExecutionDump) => void,
  ): void {
    this.reportManager.removeDumpUpdateListener(listener);
  }

  /** Clear all dump update listeners. */
  clearDumpUpdateListeners(): void {
    this.reportManager.clearDumpUpdateListeners();
  }

  /**
   * Subscribe to the generic agent progress bus. The listener receives every
   * progress event regardless of producer; narrow by `event.scope` to handle a
   * specific producer (e.g. `'aiAct'`).
   * @param listener Listener function
   * @returns A remove function that can be called to remove this listener
   */
  addProgressListener(listener: AgentProgressListener): () => void {
    return this.progressBus.subscribe(listener);
  }

  /**
   * Remove a progress listener added via {@link addProgressListener}.
   */
  removeProgressListener(listener: AgentProgressListener): void {
    this.progressBus.unsubscribe(listener);
  }

  /**
   * Clear all generic progress listeners.
   */
  clearProgressListeners(): void {
    this.progressBus.clear();
  }

  private notifyDumpUpdateListeners(executionDump?: ExecutionDump) {
    this.reportManager.notifyDumpUpdateListeners(executionDump);
  }

  async destroy() {
    // Early return if already destroyed
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;

    // A Runner cancellation can finish before a non-cooperative device call.
    // Keep the public owner from disposing the interface until that call has
    // actually settled.
    await waitForResourceIdle(this);
    await this.reportManager.waitForOperations();

    // Observers own observation frame files until explicitly disposed.
    for (const observer of this.ownedObservers) {
      try {
        await observer.dispose();
      } catch (error) {
        debug(`error disposing unexported observer during destroy: ${error}`);
      }
    }
    this.ownedObservers.clear();
    this.activeObserver = null;

    let interfaceDestroyError: unknown;
    try {
      await this.interface.destroy?.();
    } catch (error) {
      interfaceDestroyError = error;
    }

    await this.reportManager.waitForReset();
    // Owned YAML cleanup runs before its record includes cleanup errors. The
    // player publishes that record and its source snapshot before finalizing.
    if (!hasActiveYamlExecution(this)) await this.finalizeReport();

    if (interfaceDestroyError) {
      throw interfaceDestroyError;
    }
  }

  /**
   * Wait for a finite, positive duration in milliseconds and record it as a
   * Sleep task with the standard UI snapshots. Does not invoke device action
   * hooks or call a model, but standard UI capture requires valid model
   * configuration. Recorded elapsed time includes screenshot overhead.
   * Initial UI capture failure rejects before waiting; a failed final
   * screenshot does not fail an otherwise completed wait.
   */
  async sleep(
    ms: number,
    options?: { abortSignal?: AbortSignal },
  ): Promise<void> {
    options?.abortSignal?.throwIfAborted();
    await this.withReportOperation(() =>
      this.taskExecutor.sleep(ms, options?.abortSignal),
    );
  }

  async recordToReport(title?: string, opt?: RecordToReportOptions) {
    return this.withReportOperation(() => this.writeRecordToReport(title, opt));
  }

  private async writeRecordToReport(
    title?: string,
    opt?: RecordToReportOptions,
  ) {
    const abortSignal = opt?.abortSignal;
    if (abortSignal?.aborted) return;
    const now = Date.now();
    const screenshots = opt?.screenshots;
    const screenshotBase64 = opt?.screenshotBase64;
    const hasScreenshots = screenshots !== undefined;
    const hasScreenshotBase64 = screenshotBase64 !== undefined;
    if (hasScreenshots && !Array.isArray(screenshots)) {
      throw new Error('recordToReport: screenshots must be an array');
    }
    if (hasScreenshotBase64 && typeof screenshotBase64 !== 'string') {
      throw new Error('recordToReport: screenshotBase64 must be a string');
    }
    if (hasScreenshots && hasScreenshotBase64) {
      throw new Error(
        'recordToReport: provide only one of screenshots or screenshotBase64',
      );
    }
    if (opt && 'subType' in opt) {
      throw new Error('recordToReport: subType is not supported');
    }
    const customScreenshots = hasScreenshots ? screenshots : undefined;
    if (customScreenshots && customScreenshots.length === 0) {
      throw new Error('recordToReport: screenshots cannot be empty');
    }
    const screenshotInputs: RecordToReportScreenshot[] =
      customScreenshots ??
      (hasScreenshotBase64
        ? [{ base64: screenshotBase64 }]
        : [{ base64: await this.interface.screenshotBase64() }]);
    if (abortSignal?.aborted) return;

    // 1. build recorder
    const recorder: ExecutionRecorderItem[] = screenshotInputs.map(
      (screenshotInput, index) => {
        const normalizedScreenshotInput = normalizeRecordToReportScreenshot(
          screenshotInput,
          index,
        );
        const ts = now + index;
        return {
          type: 'screenshot',
          ts,
          screenshot: ScreenshotItem.create(
            normalizedScreenshotInput.base64,
            ts,
          ),
          description: normalizedScreenshotInput.description,
        };
      },
    );
    // 2. build ExecutionTaskLog
    const task: ExecutionTaskLog = {
      taskId: uuid(),
      type: 'Log',
      subType: 'Screenshot',
      status: 'finished',
      recorder,
      timing: {
        start: now,
        end: now,
        cost: 0,
      },
      param: {
        content: opt?.content || '',
      },
      executor: async () => {},
    };
    // 3. build ExecutionDump
    const executionDump = new ExecutionDump({
      id: uuid(),
      logTime: now,
      name: `Log - ${title || 'untitled'}`,
      description: opt?.content || '',
      tasks: [task],
    });
    // 4. append to execution dump
    this.appendExecutionDump(executionDump);

    this.writeOutActionDumps(executionDump);
    await this.reportManager.flushPendingWrites();
    if (abortSignal?.aborted) return;

    // Call all registered dump update listeners
    this.notifyDumpUpdateListeners(executionDump);
  }

  async recordErrorToReport(
    title: string,
    opt: {
      /** Any thrown value; normalized before it is stored in the report. */
      error: unknown;
      content?: string;
      screenshotBase64?: string;
    },
  ) {
    return this.withReportOperation(() => this.writeErrorToReport(title, opt));
  }

  private async writeErrorToReport(
    title: string,
    opt: { error: unknown; content?: string; screenshotBase64?: string },
  ) {
    const now = Date.now();
    const error = serializeError(opt.error);
    const recorder: ExecutionRecorderItem[] = [];
    const base64 =
      opt.screenshotBase64 ?? (await this.interface.screenshotBase64());
    if (base64) {
      recorder.push({
        type: 'screenshot',
        ts: now,
        screenshot: ScreenshotItem.create(base64, now),
      });
    }

    const task: ExecutionTaskLog = {
      taskId: uuid(),
      type: 'Log',
      subType: 'Error',
      status: 'failed',
      recorder,
      timing: {
        start: now,
        end: now,
        cost: 0,
      },
      param: {
        content: opt.content || '',
      },
      error,
      errorMessage: error.message,
      errorStack: error.stack,
      executor: async () => {},
    };

    const executionDump = new ExecutionDump({
      id: uuid(),
      logTime: now,
      name: title,
      description: opt.content || error.message,
      tasks: [task],
    });

    this.appendExecutionDump(executionDump);
    this.writeOutActionDumps(executionDump);
    await this.reportManager.flushPendingWrites();
    this.notifyDumpUpdateListeners(executionDump);
  }

  /**
   * @deprecated Use {@link Agent.recordToReport} instead.
   */
  async logScreenshot(
    title?: string,
    opt?: {
      content: string;
    },
  ) {
    await this.recordToReport(title, opt);
  }

  _unstableLogContent() {
    const { groupName, groupDescription, executions } = this.dump;
    return {
      groupName,
      groupDescription,
      executions: executions || [],
    };
  }

  /**
   * Freezes the current page context to be reused in subsequent AI operations
   * This avoids recalculating page context for each operation
   */
  async freezePageContext(): Promise<void> {
    debug('Freezing page context');
    const uiContext = await this._snapshotContext();
    // Mark the context as frozen
    uiContext._isFrozen = true;
    this.frozenUIContext = uiContext;
    debug('Page context frozen successfully');
  }

  /**
   * Unfreezes the page context, allowing AI operations to calculate context dynamically
   */
  async unfreezePageContext(): Promise<void> {
    debug('Unfreezing page context');
    this.frozenUIContext = undefined;
    debug('Page context unfrozen successfully');
  }

  private normalizeFileInput(files: string | string[]): string[] {
    const filesArray = Array.isArray(files) ? files : [files];
    return normalizeFilePaths(filesArray);
  }

  /**
   * Manually flush cache to file
   * @param options - Optional configuration
   * @param options.cleanUnused - If true, removes unused cache records before flushing
   */
  async flushCache(options?: { cleanUnused?: boolean }): Promise<void> {
    if (!this.taskCache) {
      throw new Error('Cache is not configured');
    }

    this.taskCache.flushCacheToFile(options);
  }
}

export const createAgent = (
  interfaceInstance: AbstractInterface,
  opts?: AgentOpt,
) => {
  return new Agent(interfaceInstance, opts);
};
