import { ScreenshotItem } from '@/screenshot-item';
import { setTimingFieldOnce } from '@/task-timing';
import {
  ExecutionDump,
  type ExecutionRecorderItem,
  type ExecutionTask,
  type ExecutionTaskActionApply,
  type ExecutionTaskApply,
  type ExecutionTaskPlanningLocateOutput,
  type ExecutionTaskProgressOptions,
  type ExecutionTaskReturn,
  type ExecutorContext,
  type PlanningActionParamError,
  type UIContext,
} from '@/types';
import {
  type SerializedError,
  serializeError,
  truncateSerializedErrorString,
} from '@midscene/shared/agent-tools/error-formatter';
import { getDebug } from '@midscene/shared/logger';
import { assert, uuid } from '@midscene/shared/utils';

const debug = getDebug('task-runner');
const UI_CONTEXT_CACHE_TTL_MS = 300;

function serializeTaskError(
  error: unknown,
  signal?: AbortSignal,
): SerializedError {
  const serializedError = serializeError(error);
  // Do not relabel an unrelated error that races with cancellation.
  // Preserve the original stack and diagnostics alongside the explanation.
  if (signal?.aborted && error === signal.reason) {
    serializedError.message = truncateSerializedErrorString(
      `Operation interrupted by an external abort signal.\nReason: ${serializedError.message}`,
    );
  }
  return serializedError;
}

/**
 * A native, per-task lifecycle notification. The runner is the single source
 * of truth for when a task actually transitions, so it reports each transition
 * exactly once with the task that changed. Consumers no longer have to re-scan
 * the task list and diff it against remembered keys to reconstruct this stream.
 */
export type TaskRunnerEventKind =
  | 'append'
  | 'start'
  | 'finish'
  | 'error'
  | 'cancel';

export interface TaskRunnerEvent {
  kind: TaskRunnerEventKind;
  task: ExecutionTask;
  runner: TaskRunner;
}

export interface SerializedErrorTask {
  taskId: string;
  type: ExecutionTask['type'];
  subType?: string;
  status: ExecutionTask['status'];
  thought?: string;
  errorMessage?: string;
}

export interface SerializedTaskExecutionError extends SerializedError {
  code: 'TASK_EXECUTION_FAILED';
  cause: SerializedError;
  task?: SerializedErrorTask;
}

function explicitLocateOutcome(
  task: ExecutionTask | null,
): 'not-found' | undefined {
  if (task?.type !== 'Planning' || task.subType !== 'Locate') {
    return undefined;
  }
  const dump = task.log?.dump;
  if (dump?.type !== 'locate') {
    return undefined;
  }
  const formatResponse = dump.taskInfo?.formatResponse;
  return formatResponse?.outcome === 'not-found' ? 'not-found' : undefined;
}

function serializeErrorTask(
  task: ExecutionTask | null,
): SerializedErrorTask | undefined {
  if (!task) {
    return undefined;
  }

  return {
    taskId: truncateSerializedErrorString(task.taskId),
    type: task.type,
    ...(task.subType === undefined
      ? {}
      : { subType: truncateSerializedErrorString(task.subType) }),
    status: task.status,
    ...(task.thought === undefined
      ? {}
      : { thought: truncateSerializedErrorString(task.thought) }),
    ...(task.errorMessage === undefined
      ? {}
      : {
          errorMessage: truncateSerializedErrorString(task.errorMessage),
        }),
  };
}

export type TaskRunnerEventListener = (
  event: TaskRunnerEvent,
) => Promise<void> | void;

/** Minimal prompt-image shape retained as report asset metadata. */
export interface ExecutionReferenceImage {
  readonly url: string;
}

type TaskRunnerInitOptions = ExecutionTaskProgressOptions & {
  tasks?: ExecutionTaskApply[];
  abortSignal?: AbortSignal;
  referenceImages?: readonly ExecutionReferenceImage[];
  /**
   * Coarse "the execution snapshot changed" signal. Fires on any state change
   * (append, status flips, completion) with the whole runner, so consumers can
   * re-dump/re-render the current snapshot. Deliberately batch-granular, unlike
   * the per-task {@link onTaskEvent} stream.
   */
  onSnapshotChange?: (
    runner: TaskRunner,
    error?: TaskExecutionError,
  ) => Promise<void> | void;
  onTaskEvent?: TaskRunnerEventListener;
};

type TaskRunnerOperationOptions = {
  allowWhenError?: boolean;
};

export class TaskRunner {
  readonly id: string;
  name: string;

  tasks: ExecutionTask[];

  // status of runner
  status: 'init' | 'pending' | 'running' | 'completed' | 'error';

  onTaskStart?: ExecutionTaskProgressOptions['onTaskStart'];

  private readonly uiContextBuilder: (
    signal?: AbortSignal,
  ) => Promise<UIContext>;
  private readonly abortSignal?: AbortSignal;

  private readonly onSnapshotChange?:
    | ((runner: TaskRunner, error?: TaskExecutionError) => Promise<void> | void)
    | undefined;

  private readonly taskEventListeners = new Set<TaskRunnerEventListener>();

  private readonly executionLogTime: number;

  private readonly referenceImageUrls = new Set<string>();

  constructor(
    name: string,
    uiContextBuilder: (signal?: AbortSignal) => Promise<UIContext>,
    options?: TaskRunnerInitOptions,
  ) {
    this.id = uuid();
    this.status =
      options?.tasks && options.tasks.length > 0 ? 'pending' : 'init';
    this.name = name;
    this.tasks = (options?.tasks || []).map((item) =>
      this.markTaskAsPending(item),
    );
    this.onTaskStart = options?.onTaskStart;
    this.uiContextBuilder = uiContextBuilder;
    this.abortSignal = options?.abortSignal;
    this.onSnapshotChange = options?.onSnapshotChange;
    if (options?.onTaskEvent) {
      this.taskEventListeners.add(options.onTaskEvent);
    }
    this.executionLogTime = Date.now();
    this.addReferenceImages(options?.referenceImages ?? []);
  }

  addReferenceImages(images: readonly ExecutionReferenceImage[]): void {
    for (const image of images) {
      this.referenceImageUrls.add(image.url);
    }
  }

  private async emitSnapshotChange(error?: TaskExecutionError): Promise<void> {
    if (!this.onSnapshotChange) {
      return;
    }
    await this.onSnapshotChange(this, error);
  }

  addTaskEventListener(listener: TaskRunnerEventListener): () => void {
    this.taskEventListeners.add(listener);
    return () => {
      this.taskEventListeners.delete(listener);
    };
  }

  private async emitTaskEvent(
    kind: TaskRunnerEventKind,
    task: ExecutionTask,
  ): Promise<void> {
    for (const listener of this.taskEventListeners) {
      try {
        await listener({ kind, task, runner: this });
      } catch (error) {
        console.error('Error in onTaskEvent listener', error);
      }
    }
  }

  private lastUiContext?: {
    reportContext: UIContext;
    executionContext: UIContext;
    capturedAt: number;
  };
  private lastUiContextExpiryTimer?: ReturnType<typeof setTimeout>;

  private clearLastUiContext(): void {
    if (this.lastUiContextExpiryTimer) {
      clearTimeout(this.lastUiContextExpiryTimer);
      this.lastUiContextExpiryTimer = undefined;
    }
    this.lastUiContext = undefined;
  }

  private setLastUiContext(
    frame: NonNullable<TaskRunner['lastUiContext']>,
  ): void {
    this.clearLastUiContext();
    this.lastUiContext = frame;
    const timer = setTimeout(() => {
      if (this.lastUiContext === frame) {
        this.clearLastUiContext();
      }
    }, UI_CONTEXT_CACHE_TTL_MS + 1);
    if (typeof timer === 'object' && typeof timer.unref === 'function') {
      timer.unref();
    }
    this.lastUiContextExpiryTimer = timer;
  }

  private async getUiContext(options?: { forceRefresh?: boolean }): Promise<
    typeof this.lastUiContext
  > {
    this.abortSignal?.throwIfAborted();
    const now = Date.now();
    const shouldReuse =
      !options?.forceRefresh &&
      this.lastUiContext &&
      now - this.lastUiContext.capturedAt <= UI_CONTEXT_CACHE_TTL_MS;

    if (shouldReuse && this.lastUiContext) {
      debug(
        `reuse cached uiContext captured ${now - this.lastUiContext.capturedAt}ms ago`,
      );
      return this.lastUiContext;
    }

    try {
      const uiContext = await this.uiContextBuilder(this.abortSignal);
      this.abortSignal?.throwIfAborted();
      if (uiContext) {
        // A completed task may persist its screenshot before the next task
        // reuses this frame. Keep the live input only in the one-frame cache
        // and auto-evict once the TTL expires so retained runners never pin
        // unpersisted base64 strings in memory.
        const screenshot = uiContext.screenshot;
        this.setLastUiContext({
          reportContext: uiContext,
          executionContext:
            ScreenshotItem.isScreenshotItem(screenshot) &&
            screenshot.hasBase64()
              ? { ...uiContext, screenshot: screenshot.forkForExecution() }
              : uiContext,
          capturedAt: Date.now(),
        });
      } else {
        this.clearLastUiContext();
      }
      return this.lastUiContext;
    } catch (error) {
      this.clearLastUiContext();
      throw error;
    }
  }

  private async captureScreenshot(): Promise<ScreenshotItem | undefined> {
    try {
      const uiContext = await this.getUiContext({ forceRefresh: true });
      return uiContext?.reportContext.screenshot;
    } catch (error) {
      console.error('error while capturing screenshot', error);
    }
    return undefined;
  }

  private attachRecorderItem(
    task: ExecutionTask,
    screenshot: ScreenshotItem | undefined,
    phase: 'after-calling',
  ): void {
    if (!phase || !screenshot) {
      return;
    }

    const recorderItem: ExecutionRecorderItem = {
      type: 'screenshot',
      ts: Date.now(),
      screenshot,
      timing: phase,
    };

    if (!task.recorder) {
      task.recorder = [recorderItem];
      return;
    }
    task.recorder.push(recorderItem);
  }

  private markTaskAsPending(task: ExecutionTaskApply): ExecutionTask {
    return {
      taskId: uuid(),
      status: 'pending',
      ...task,
    };
  }

  private normalizeStatusFromError(
    options?: TaskRunnerOperationOptions,
    errorMessage?: string,
  ): void {
    if (this.status !== 'error') {
      return;
    }
    assert(
      options?.allowWhenError,
      errorMessage ||
        `task runner is in error state, cannot proceed\nerror=${this.latestErrorTask()?.errorMessage}\n${this.latestErrorTask()?.errorStack}`,
    );
    // reset runner state so new tasks can run
    this.status = this.tasks.length > 0 ? 'pending' : 'init';
  }

  async append(
    task: ExecutionTaskApply[] | ExecutionTaskApply,
    options?: TaskRunnerOperationOptions,
  ): Promise<void> {
    this.abortSignal?.throwIfAborted();
    this.normalizeStatusFromError(
      options,
      `task runner is in error state, cannot append task\nerror=${this.latestErrorTask()?.errorMessage}\n${this.latestErrorTask()?.errorStack}`,
    );
    const appended: ExecutionTask[] = [];
    if (Array.isArray(task)) {
      appended.push(...task.map((item) => this.markTaskAsPending(item)));
    } else {
      appended.push(this.markTaskAsPending(task));
    }
    this.tasks.push(...appended);
    if (this.status !== 'running') {
      this.status = 'pending';
    }
    await this.emitSnapshotChange();
    for (const appendedTask of appended) {
      await this.emitTaskEvent('append', appendedTask);
    }
  }

  async appendAndFlush(
    task: ExecutionTaskApply[] | ExecutionTaskApply,
    options?: TaskRunnerOperationOptions,
  ): Promise<{ output: any; thought?: string } | undefined> {
    await this.append(task, options);
    return this.flush(options);
  }

  async flush(
    options?: TaskRunnerOperationOptions,
  ): Promise<{ output: any; thought?: string } | undefined> {
    if (this.status === 'init' && this.tasks.length > 0) {
      console.warn(
        'illegal state for task runner, status is init but tasks are not empty',
      );
    }

    this.normalizeStatusFromError(options, 'task runner is in error state');
    assert(this.status !== 'running', 'task runner is already running');
    assert(this.status !== 'completed', 'task runner is already completed');

    const nextPendingIndex = this.tasks.findIndex(
      (task) => task.status === 'pending',
    );
    if (nextPendingIndex < 0) {
      // all tasks are completed
      return;
    }

    this.status = 'running';
    await this.emitSnapshotChange();
    let taskIndex = nextPendingIndex;
    let successfullyCompleted = true;

    let previousFindOutput: ExecutionTaskPlanningLocateOutput | undefined;

    while (taskIndex < this.tasks.length) {
      const task = this.tasks[taskIndex];
      assert(
        task.status === 'pending',
        `task status should be pending, but got: ${task.status}`,
      );
      let taskStarted = false;
      try {
        this.abortSignal?.throwIfAborted();
        taskStarted = true;
        task.timing = { start: Date.now() };
        task.status = 'running';
        await this.emitSnapshotChange();
        await this.emitTaskEvent('start', task);
        this.abortSignal?.throwIfAborted();
        try {
          if (this.onTaskStart) {
            await this.onTaskStart(task, this.abortSignal);
          }
        } catch (e) {
          console.error('error in onTaskStart', e);
        }
        this.abortSignal?.throwIfAborted();
        assert(
          ['Insight', 'Action Space', 'Planning'].indexOf(task.type) >= 0,
          `unsupported task type: ${task.type}`,
        );

        const { executor } = task;
        assert(executor, `executor is required for task type: ${task.type}`);

        let returnValue;
        // For Insight tasks (Query/Assert/WaitFor), always get fresh context
        // to ensure we have the latest UI state after any preceding actions
        const forceRefresh = task.type === 'Insight';
        setTimingFieldOnce(task.timing, 'getUiContextStart');
        const frame = await this.getUiContext({ forceRefresh });
        setTimingFieldOnce(task.timing, 'getUiContextEnd');
        this.abortSignal?.throwIfAborted();

        task.uiContext = frame?.reportContext;
        const executorContext: ExecutorContext = {
          task,
          element: previousFindOutput?.element,
          uiContext: frame?.executionContext,
          signal: this.abortSignal,
        };

        if (task.type === 'Insight') {
          assert(
            task.subType === 'Query' ||
              task.subType === 'Assert' ||
              task.subType === 'WaitFor' ||
              task.subType === 'Boolean' ||
              task.subType === 'Number' ||
              task.subType === 'String' ||
              task.subType === 'FailureAnalysis',
            `unsupported service subType: ${task.subType}`,
          );
          returnValue = await task.executor(executorContext);
        } else if (task.type === 'Planning') {
          returnValue = await task.executor(executorContext);
          if (task.subType === 'Locate') {
            previousFindOutput = (
              returnValue as ExecutionTaskReturn<ExecutionTaskPlanningLocateOutput>
            )?.output;
          }
        } else if (task.type === 'Action Space') {
          try {
            returnValue = await task.executor(executorContext);
          } finally {
            // The short TTL still lets planning and the action itself share one
            // context. Once an action settles, time alone can no longer prove
            // that the cached context represents the current UI.
            this.clearLastUiContext();
          }
        } else {
          console.warn(
            `unsupported task type: ${task.type}, will try to execute it directly`,
          );
          returnValue = await task.executor(executorContext);
        }

        this.abortSignal?.throwIfAborted();
        const isLastTask = taskIndex === this.tasks.length - 1;

        if (isLastTask) {
          setTimingFieldOnce(task.timing, 'captureAfterCallingSnapshotStart');
          const screenshot = await this.captureScreenshot();
          this.abortSignal?.throwIfAborted();
          this.attachRecorderItem(task, screenshot, 'after-calling');
          setTimingFieldOnce(task.timing, 'captureAfterCallingSnapshotEnd');
        }
        // Cancellation may arrive during the report screenshot, after planning
        // has returned but before the next batch of actions is built.
        this.abortSignal?.throwIfAborted();

        Object.assign(task, returnValue);
        task.status = 'finished';
        task.timing.end = Date.now();
        task.timing.cost = task.timing.end - task.timing.start;
        await this.emitSnapshotChange();
        await this.emitTaskEvent('finish', task);
        taskIndex++;
      } catch (error) {
        successfullyCompleted = false;
        const serializedError = serializeTaskError(error, this.abortSignal);
        task.error = serializedError;
        task.errorMessage = serializedError.message;
        task.errorStack = serializedError.stack;

        task.status = taskStarted ? 'failed' : 'cancelled';
        if (taskStarted && task.timing) {
          task.timing.end = Date.now();
          task.timing.cost = task.timing.end - task.timing.start;
        }
        await this.emitSnapshotChange();
        await this.emitTaskEvent(taskStarted ? 'error' : 'cancel', task);
        break;
      }
    }

    // set all remaining tasks as cancelled
    const cancelledTasks: ExecutionTask[] = [];
    for (let i = taskIndex + 1; i < this.tasks.length; i++) {
      this.tasks[i].status = 'cancelled';
      cancelledTasks.push(this.tasks[i]);
    }
    if (cancelledTasks.length > 0) {
      await this.emitSnapshotChange();
      for (const cancelledTask of cancelledTasks) {
        await this.emitTaskEvent('cancel', cancelledTask);
      }
    }

    let finalizeError: TaskExecutionError | undefined;
    if (!successfullyCompleted) {
      this.clearLastUiContext();
      this.status = 'error';
      // A queued cancellation must not inherit a previous failed task when
      // this flush is recovering with allowWhenError.
      const errorTask = this.tasks[taskIndex] ?? null;
      const error =
        errorTask?.error ??
        (this.abortSignal?.aborted
          ? serializeTaskError(this.abortSignal.reason, this.abortSignal)
          : {
              name: 'Error',
              message: 'Task execution failed',
            });
      finalizeError = new TaskExecutionError(
        error,
        serializeErrorTask(errorTask),
        explicitLocateOutcome(errorTask),
      );
      await this.emitSnapshotChange(finalizeError);
    } else {
      this.status = 'completed';
      await this.emitSnapshotChange();
    }

    if (finalizeError) {
      throw finalizeError;
    }

    if (this.tasks.length) {
      // return the last output
      const outputIndex = Math.min(taskIndex, this.tasks.length - 1);
      const { thought, output } = this.tasks[outputIndex];
      return {
        thought,
        output,
      };
    }
  }

  isInErrorState(): boolean {
    return this.status === 'error';
  }

  latestErrorTask(): ExecutionTask | null {
    if (this.status !== 'error') {
      return null;
    }
    // Find the LAST failed task (not the first one)
    // This is important when using allowWhenError to continue after errors
    for (let i = this.tasks.length - 1; i >= 0; i--) {
      if (this.tasks[i].status === 'failed') {
        return this.tasks[i];
      }
    }
    return null;
  }

  dump(): ExecutionDump {
    return new ExecutionDump(
      {
        id: this.id,
        logTime: this.executionLogTime,
        name: this.name,
        tasks: this.tasks,
      },
      { referenceImageUrls: [...this.referenceImageUrls] },
    );
  }

  async appendErrorPlan(errorMsg: string): Promise<{
    output: undefined;
    runner: TaskRunner;
  }> {
    const errorTask: ExecutionTaskActionApply<PlanningActionParamError> = {
      type: 'Action Space',
      subType: 'Error',
      param: {
        thought: errorMsg,
      },
      thought: errorMsg,
      executor: async () => {
        throw new Error(errorMsg || 'error without thought');
      },
    };
    // Record the stop reason even when the preceding task failed.
    await this.appendAndFlush(errorTask, { allowWhenError: true });

    return {
      output: undefined,
      runner: this,
    };
  }
}

export class TaskExecutionError extends Error {
  readonly code = 'TASK_EXECUTION_FAILED' as const;

  override readonly cause: SerializedError;

  readonly task?: SerializedErrorTask;

  /** Present only when the locate protocol explicitly parsed an absent target. */
  readonly locateOutcome?: 'not-found';

  constructor(
    error: SerializedError,
    task?: SerializedErrorTask,
    locateOutcome?: 'not-found',
  ) {
    super(error.message, { cause: error });
    this.name = 'TaskExecutionError';
    this.cause = error;
    this.task = task;
    this.locateOutcome = locateOutcome;
    if (this.stack) {
      this.stack = truncateSerializedErrorString(this.stack);
    }
  }

  /**
   * Return the same bounded fields already stored on the live error. The
   * wrapper stack identifies where TaskExecutionError was created; cause.stack
   * preserves the executor's original stack.
   */
  toJSON(): SerializedTaskExecutionError {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.stack === undefined ? {} : { stack: this.stack }),
      cause: this.cause,
      ...(this.task === undefined ? {} : { task: this.task }),
    };
  }
}
