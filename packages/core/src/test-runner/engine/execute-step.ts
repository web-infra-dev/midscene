import type { TestRunReportOperationEvent } from '../../test-run-report';
import {
  NodeExecutionError,
  NodeInputValidationError,
  StepTimeoutError,
  WorkflowError,
  isNodeExecutionError,
  normalizeNodeExecutionError,
} from '../errors';
import type {
  NodeDefinition,
  NodeReportCollector,
  NodeReportTrace,
  NodeReportWarning,
  NodeResult,
} from '../node/types';
import type { NormalizedStep } from '../parser/types';
import {
  type StepOutputStore,
  type StoredStepOutput,
  snapshotStepData,
} from '../step-outputs';
import { resolveStepInput } from '../step-references';
import {
  isResourceAdmissionError,
  linkResourceSignal,
  observeResourceOperations,
  recordOperation,
  setResourceOperationIdentity,
  trackResourceOperation,
} from './resource-operations';
import type {
  NodeCaseContext,
  NodeDocumentContext,
  NodeExecutionPhase,
  NodeScopeTeardown,
  StepRunResult,
  WorkflowReportSource,
} from './types';

export const REPORT_SNAPSHOT_TIMEOUT_MS = 5000;

function validateNodeOutput<TData>(
  output: unknown,
  node: string,
): NodeResult<TData> | undefined {
  if (output === undefined) {
    return undefined;
  }

  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    throw new NodeExecutionError(
      node,
      new TypeError('Node output must be an object or undefined.'),
    );
  }

  if (
    'summary' in output &&
    output.summary !== undefined &&
    typeof output.summary !== 'string'
  ) {
    throw new NodeExecutionError(
      node,
      new TypeError('Node output summary must be a string.'),
    );
  }

  // Node data is an API value. JSON serialization belongs to the publisher;
  // serialization failure must not turn completed actions into retryable work.

  return output as NodeResult<TData>;
}

function createStepResultBase(
  step: NormalizedStep,
  startedAt: Date,
  phase: NodeExecutionPhase,
  stepIndex: number,
) {
  const endedAt = new Date();
  return {
    node: step.node,
    phase,
    stepIndex,
    input: step.input,
    meta: step.meta,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: Math.max(0, endedAt.getTime() - startedAt.getTime()),
  };
}

async function executeNode<TOutputData>(
  step: NormalizedStep,
  execute: (signal: AbortSignal) => unknown,
  phase: NodeExecutionPhase,
  stepIndex: number,
  options: {
    stepOutputs?: StepOutputStore;
    parentSignal?: AbortSignal;
    timeoutMs?: number;
    identity: { scopeId: string; stepId: string; node: string };
    onEvent(event: TestRunReportOperationEvent): void;
  },
): Promise<StepRunResult<TOutputData>> {
  const startedAt = new Date();
  const stepName = step.meta.name;
  const abortController = new AbortController();
  const parentSignal = options.parentSignal;
  linkResourceSignal(abortController.signal, parentSignal);
  setResourceOperationIdentity(abortController.signal, options.identity);
  const stopObserving = observeResourceOperations(
    abortController.signal,
    options.onEvent,
  );
  const abortFromParent = () => abortController.abort(parentSignal?.reason);
  if (parentSignal?.aborted) abortFromParent();
  else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  const { timeoutMs } = options;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortGraceTimeout: ReturnType<typeof setTimeout> | undefined;
  const execution = Promise.resolve().then(() => {
    abortController.signal.throwIfAborted();
    return execute(abortController.signal);
  });
  const observation = recordOperation(
    execution,
    abortController.signal,
    'node',
  );
  // A custom node's teardown cannot dispose what its actual execution still uses.
  trackResourceOperation(
    {},
    execution,
    abortController.signal,
    'node',
    observation,
  );
  let returnedStatus: 'success' | 'failed' | 'not-run' = 'failed';
  let settleOnAbort: (() => void) | undefined;
  const abortedExecution = new Promise<never>((_, reject) => {
    settleOnAbort = () => {
      // Abort listeners run synchronously. Wait one task before rejecting so a
      // cooperative node can settle in response to the forwarded abort first.
      abortGraceTimeout = setTimeout(() => {
        reject(abortController.signal.reason);
      }, 0);
    };
    if (abortController.signal.aborted) settleOnAbort();
    else
      abortController.signal.addEventListener('abort', settleOnAbort, {
        once: true,
      });
  });
  const timeoutExecution =
    timeoutMs === undefined
      ? undefined
      : new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            if (abortController.signal.aborted) {
              reject(abortController.signal.reason);
              return;
            }
            const timeoutError = new StepTimeoutError(timeoutMs, step.node);
            abortController.abort(timeoutError);
            reject(timeoutError);
          }, timeoutMs);
        });
  const settledExecution = Promise.race([
    execution,
    abortedExecution,
    ...(timeoutExecution === undefined ? [] : [timeoutExecution]),
  ]);

  try {
    const output = validateNodeOutput<TOutputData>(
      await settledExecution,
      step.node,
    );
    if (stepName !== undefined) {
      const data = output?.data;
      const storedData =
        data === undefined ? undefined : snapshotStepData(step.node, data);
      options.stepOutputs?.set(
        stepName,
        Object.freeze({
          name: stepName,
          node: step.node,
          status: 'success',
          data: storedData,
        }),
      );
    }
    returnedStatus = 'success';
    return {
      ...createStepResultBase(step, startedAt, phase, stepIndex),
      status: 'success',
      continuedAfterError: false,
      ...(output === undefined ? {} : { output }),
    };
  } catch (error) {
    if (isResourceAdmissionError(error)) {
      returnedStatus = 'not-run';
      return {
        node: step.node,
        phase,
        stepIndex,
        input: step.input,
        meta: step.meta,
        status: 'not-run',
        notRunReason: error.message,
        ...(error.blockedBy ? { blockedBy: error.blockedBy } : {}),
        continuedAfterError: step.meta.continueOnError,
        error,
      };
    }
    if (stepName !== undefined) {
      options.stepOutputs?.set(
        stepName,
        Object.freeze({ name: stepName, node: step.node, status: 'failed' }),
      );
    }
    let output: NodeResult<TOutputData> | undefined;
    let failure = error;
    if (isNodeExecutionError(error) && error.output !== undefined) {
      try {
        output = validateNodeOutput<TOutputData>(error.output, step.node);
      } catch (validationError) {
        failure = validationError;
      }
    }
    return {
      ...createStepResultBase(step, startedAt, phase, stepIndex),
      status: 'failed',
      continuedAfterError: step.meta.continueOnError,
      error: normalizeNodeExecutionError(failure, step.node),
      ...(output === undefined ? {} : { output }),
    };
  } finally {
    observation.runnerReturned(returnedStatus);
    stopObserving();
    if (timeout !== undefined) clearTimeout(timeout);
    if (abortGraceTimeout !== undefined) clearTimeout(abortGraceTimeout);
    if (settleOnAbort !== undefined) {
      abortController.signal.removeEventListener('abort', settleOnAbort);
    }
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

type StepExecutionTarget =
  | { scope: 'case'; case: NodeCaseContext }
  | { scope: 'document'; document: NodeDocumentContext };

const MAX_STEP_WARNINGS = 50;

function createNodeReportCollector(
  node: string,
  timeoutMs?: number,
): {
  collector: NodeReportCollector;
  close(): Promise<NonNullable<StepRunResult['report']>>;
} {
  const traces = new Map<string, NodeReportTrace>();
  const warnings = new Map<string, NodeReportWarning>();
  const captures: Array<Parameters<NodeReportCollector['onSnapshot']>[0]> = [];
  let accepting = true;
  let aiAnalysis: string | undefined;

  return {
    collector: Object.freeze({
      deadlineAt: timeoutMs === undefined ? undefined : Date.now() + timeoutMs,
      setFailureAnalysis(analysis: string) {
        if (!accepting)
          throw new NodeExecutionError(
            node,
            new Error('Cannot add analysis after the Step has closed.'),
          );
        aiAnalysis = analysis.trim().slice(0, 1200);
      },
      addWarning(warning: NodeReportWarning): void {
        if (!accepting) {
          throw new NodeExecutionError(
            node,
            new Error(
              'Report warnings can only be added while the current Step is running.',
            ),
          );
        }
        if (!warning || typeof warning !== 'object' || Array.isArray(warning)) {
          throw new NodeExecutionError(
            node,
            new TypeError('Report warning must be an object.'),
          );
        }
        if (
          typeof warning.title !== 'string' ||
          warning.title.trim().length === 0
        ) {
          throw new NodeExecutionError(
            node,
            new TypeError('Report warning title must be non-empty.'),
          );
        }
        if (warning.code !== undefined && typeof warning.code !== 'string') {
          throw new NodeExecutionError(
            node,
            new TypeError('Report warning code must be a string.'),
          );
        }
        if (
          warning.message !== undefined &&
          typeof warning.message !== 'string'
        ) {
          throw new NodeExecutionError(
            node,
            new TypeError('Report warning message must be a string.'),
          );
        }
        const code = warning.code?.trim();
        const title = warning.title.trim();
        const message = warning.message?.trim();
        const key = JSON.stringify([code ?? '', title, message ?? '']);
        if (warnings.has(key) || warnings.size >= MAX_STEP_WARNINGS) return;
        warnings.set(
          key,
          Object.freeze({
            ...(code ? { code } : {}),
            title,
            ...(message ? { message } : {}),
          }),
        );
      },
      onSnapshot(capture: Parameters<NodeReportCollector['onSnapshot']>[0]) {
        if (!accepting || typeof capture !== 'function')
          throw new WorkflowError(
            'A report snapshot callback must be registered while the Step is running.',
            { code: 'REPORT_SNAPSHOT_REGISTRATION' },
          );
        captures.push(capture);
      },
      addTrace(trace: NodeReportTrace): void {
        if (!accepting) {
          throw new NodeExecutionError(
            node,
            new Error(
              'Report traces can only be added while the current Step is running.',
            ),
          );
        }
        if (
          !trace ||
          typeof trace !== 'object' ||
          (trace as { type?: unknown }).type !== 'midscene-execution'
        ) {
          throw new NodeExecutionError(
            node,
            new TypeError('Report trace type must be "midscene-execution".'),
          );
        }
        if (
          typeof trace.executionId !== 'string' ||
          trace.executionId.trim().length === 0
        ) {
          throw new NodeExecutionError(
            node,
            new TypeError('Report trace executionId must be non-empty.'),
          );
        }
        const normalized = Object.freeze({
          type: 'midscene-execution' as const,
          executionId: trace.executionId,
          ...(trace.metrics ? { metrics: structuredClone(trace.metrics) } : {}),
        });
        traces.set(`${normalized.type}:${normalized.executionId}`, normalized);
      },
    }),
    async close(): Promise<NonNullable<StepRunResult['report']>> {
      accepting = false;
      const closedTraces = Object.freeze([...traces.values()]);
      const closedWarnings = warnings.size
        ? Object.freeze([...warnings.values()])
        : undefined;
      const evidence = {
        traces: closedTraces,
        ...(closedWarnings ? { warnings: closedWarnings } : {}),
        ...(aiAnalysis ? { aiAnalysis } : {}),
      };
      if (!captures.length) return Object.freeze(evidence);
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new WorkflowError(
            'Agent report snapshot collection timed out.',
            {
              code: 'REPORT_SNAPSHOT_TIMEOUT',
              details: { timeoutMs: REPORT_SNAPSHOT_TIMEOUT_MS },
            },
          );
          controller.abort(error);
          reject(error);
        }, REPORT_SNAPSHOT_TIMEOUT_MS);
      });
      const outcomes = await Promise.all(
        captures.map(async (capture) => {
          try {
            const source = await Promise.race([
              Promise.resolve().then(() =>
                capture(controller.signal, closedTraces),
              ),
              expired,
            ]);
            if (
              !source ||
              typeof source.sourcePath !== 'string' ||
              !source.sourcePath.trim() ||
              (source.dumpPath !== undefined &&
                (typeof source.dumpPath !== 'string' ||
                  !source.dumpPath.trim()))
            )
              throw new Error(
                'Agent report capture must return sourcePath and a valid optional dumpPath.',
              );
            const captured = source.dumpPath
              ? source
              : {
                  ...source,
                  collection: {
                    status: 'partial' as const,
                    capturedAt:
                      source.collection?.capturedAt ?? new Date().toISOString(),
                    reason:
                      source.collection?.reason ??
                      'HTML report captures do not guarantee an immutable cutoff.',
                  },
                };
            return {
              source: Object.freeze({
                ...captured,
                ...(captured.collection
                  ? { collection: Object.freeze({ ...captured.collection }) }
                  : {}),
              }),
            };
          } catch (error) {
            return {
              error:
                error instanceof WorkflowError
                  ? error
                  : new WorkflowError(
                      `Agent report snapshot collection failed: ${String(error)}`,
                      { code: 'REPORT_SNAPSHOT_FAILED', cause: error },
                    ),
            };
          }
        }),
      );
      if (timer !== undefined) clearTimeout(timer);
      const sources = outcomes.flatMap((outcome) =>
        outcome.source ? [outcome.source] : [],
      );
      const errors = outcomes.flatMap((outcome) =>
        outcome.error ? [outcome.error] : [],
      );
      return Object.freeze({
        ...evidence,
        ...(sources.length ? { sources: Object.freeze(sources) } : {}),
        ...(errors.length ? { collectionErrors: Object.freeze(errors) } : {}),
      });
    },
  };
}

async function parseNodeInput<TInput, TData, TContext>(
  node: NodeDefinition<TInput, TData, TContext>,
  input: Record<string, unknown>,
): Promise<TInput> {
  if (!node.inputSchema) {
    return input as TInput;
  }

  const parsed = await node.inputSchema.safeParseAsync(input);
  if (!parsed.success) {
    throw NodeInputValidationError.fromZod(
      node.aliasFor ?? node.name,
      parsed.error,
    );
  }
  return parsed.data as TInput;
}

export async function executeStep<
  TInput = unknown,
  TOutputData = unknown,
  TContext = unknown,
>(
  step: NormalizedStep,
  node: NodeDefinition<TInput, TOutputData, TContext>,
  target: StepExecutionTarget,
  context: TContext,
  execution: {
    signal?: AbortSignal;
    stepOutputs?: StepOutputStore;
    documentStepOutputs?: ReadonlyMap<string, StoredStepOutput>;
    defaultTimeoutMs?: number;
    onTeardown?(node: string, teardown: NodeScopeTeardown): void;
  } = {},
): Promise<StepRunResult<TOutputData>> {
  if (node.aliasFor) step = { ...step, node: node.aliasFor };
  const phase =
    target.scope === 'case' ? target.case.phase : target.document.phase;
  const stepIndex =
    target.scope === 'case' ? target.case.stepIndex : target.document.stepIndex;

  const timeoutMs = step.meta.timeoutMs ?? execution.defaultTimeoutMs;
  const reportCollector = createNodeReportCollector(step.node, timeoutMs);
  const events: TestRunReportOperationEvent[] = [];
  const scopeId =
    target.scope === 'case' ? target.case.runId : target.document.documentRunId;
  let result: StepRunResult<TOutputData> | undefined;
  let resolvedInput = step.input;

  try {
    result = await executeNode<TOutputData>(
      step,
      async (signal) => {
        resolvedInput = resolveStepInput(
          step,
          (name) =>
            execution.stepOutputs?.get(name) ??
            execution.documentStepOutputs?.get(name),
        );
        const input = await parseNodeInput(node, resolvedInput);
        signal.throwIfAborted();
        const common = {
          input,
          $: step.meta,
          sourceFile: step.sourceFile,
          signal,
          context,
          report: reportCollector.collector,
          onTeardown: (teardown: NodeScopeTeardown) => {
            if (!execution.onTeardown) {
              throw new NodeExecutionError(
                step.node,
                new Error(
                  'The current execution scope cannot register teardown.',
                ),
              );
            }
            execution.onTeardown(step.node, teardown);
          },
        };
        return target.scope === 'case'
          ? node.execute({ ...common, scope: 'case', case: target.case })
          : node.execute({
              ...common,
              scope: 'document',
              document: target.document,
            });
      },
      phase,
      stepIndex,
      {
        parentSignal: execution.signal,
        stepOutputs: execution.stepOutputs,
        timeoutMs,
        identity: {
          scopeId,
          stepId: `${scopeId}:${phase}:${stepIndex}`,
          node: step.node,
        },
        onEvent: (event) => events.push(event),
      },
    );
  } finally {
    const report = await reportCollector.close();
    if (result)
      result = {
        ...result,
        operations: Object.freeze({
          capturedAt: new Date().toISOString(),
          events: Object.freeze([...events]),
        }),
      };
    if (
      (report.aiAnalysis ||
        report.warnings?.length ||
        report.traces.length ||
        report.sources?.length ||
        report.collectionErrors?.length) &&
      result
    ) {
      result = { ...result, report };
    }
  }

  if (!result) {
    throw new NodeExecutionError(
      step.node,
      new Error('Step execution completed without a result.'),
    );
  }
  if (resolvedInput !== step.input) result.input = resolvedInput;
  return result;
}
