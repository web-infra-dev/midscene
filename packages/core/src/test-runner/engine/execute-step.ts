import type { TestRunReportOperationEvent } from '../../test-run-report';
import {
  NodeExecutionError,
  NodeInputValidationError,
  StepTimeoutError,
  WorkflowError,
  isNodeExecutionError,
  normalizeNodeExecutionError,
  redactSensitiveError,
  reportableStepError,
} from '../errors';
import type {
  NodeDefinition,
  NodeReportCollector,
  NodeReportTrace,
  NodeResult,
} from '../node/types';
import type { NormalizedStep } from '../parser/types';
import { REDACTED, sanitizeReportValue } from '../reporting/sanitize';
import {
  type StepOutputStore,
  type StoredStepOutput,
  snapshotStepData,
} from '../step-outputs';
import {
  collectStepReferenceFields,
  resolveStepInput,
} from '../step-references';
import {
  isResourceAdmissionError,
  linkResourceSignal,
  observeResourceOperations,
  recordOperation,
  redactResourceOperationErrors,
  setResourceOperationIdentity,
  trackResourceOperation,
} from './resource-operations';
import { reportPathsFromTeardown } from './scope-teardown';
import type {
  NodeCaseContext,
  NodeDocumentContext,
  NodeExecutionPhase,
  NodeScopeTeardown,
  StepRunResult,
  WorkflowReportSource,
} from './types';

export const REPORT_SNAPSHOT_TIMEOUT_MS = 5000;

function reportStepOutput<T>(
  output: NodeResult<T> | undefined,
  redact: boolean,
): Pick<StepRunResult<T>, 'output' | 'outputRedactedPaths'> {
  if (!output) return {};
  if (!redact) return { output };
  return {
    output: {
      ...(output.summary === undefined ? {} : { summary: REDACTED }),
      ...(output.data === undefined ? {} : { data: REDACTED }),
    },
    ...(output.summary !== undefined || output.data !== undefined
      ? { outputRedactedPaths: ['$'] }
      : {}),
  };
}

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

  const { summary, data } = output as NodeResult<TData>;
  if (summary !== undefined && typeof summary !== 'string') {
    throw new NodeExecutionError(
      node,
      new TypeError('Node output summary must be a string.'),
    );
  }

  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(data !== undefined ? { data } : {}),
  };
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
    isPrivateStep: boolean;
    stepOutputs?: StepOutputStore;
    parentSignal?: AbortSignal;
    defaultTimeoutMs?: number;
    identity: { scopeId: string; stepId: string; node: string };
    onEvent(event: TestRunReportOperationEvent): void;
  },
): Promise<StepRunResult<TOutputData>> {
  const startedAt = new Date();
  const stepId = step.meta.id;
  const isSensitiveStep = Boolean(step.meta.sensitive);
  const abortController = new AbortController();
  if (options.isPrivateStep)
    redactResourceOperationErrors(abortController.signal);
  const parentSignal = options.parentSignal;
  linkResourceSignal(abortController.signal, parentSignal);
  setResourceOperationIdentity(abortController.signal, options.identity);
  const stopObserving = observeResourceOperations(
    abortController.signal,
    options.onEvent,
  );
  const abortFromParent = () => {
    abortController.abort(parentSignal?.reason);
  };
  if (parentSignal?.aborted) abortFromParent();
  else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  const timeoutMs = step.meta.timeoutMs ?? options.defaultTimeoutMs;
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
            const { node } = step;
            const timeoutError = reportableStepError(
              () => new StepTimeoutError(timeoutMs, node),
            );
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
    const rawOutput = await settledExecution;
    const output = validateNodeOutput<TOutputData>(rawOutput, step.node);
    // Legacy YAML assigns an anonymous result slot even for explicitly returned undefined data.
    if (
      step.meta.captureResult &&
      output &&
      output.data === undefined &&
      Object.hasOwn(rawOutput as object, 'data')
    )
      output.data = undefined;
    if (stepId !== undefined) {
      if (output?.data !== undefined)
        output.data = snapshotStepData(step.node, output.data) as TOutputData;
      options.stepOutputs?.set(
        stepId,
        Object.freeze({
          id: stepId,
          node: step.node,
          status: 'success',
          sensitive: isSensitiveStep,
          summary: output?.summary,
          data: output?.data,
        }),
      );
    }
    returnedStatus = 'success';
    return {
      ...createStepResultBase(step, startedAt, phase, stepIndex),
      status: 'success',
      continuedAfterError: false,
      ...reportStepOutput(output, isSensitiveStep),
    };
  } catch (error) {
    const { isPrivateStep } = options;
    if (isResourceAdmissionError(error)) {
      const admission = isPrivateStep ? error.redacted() : error;
      returnedStatus = 'not-run';
      return {
        node: step.node,
        phase,
        stepIndex,
        input: step.input,
        meta: step.meta,
        status: 'not-run',
        notRunReason: admission.message,
        ...(admission.blockedBy ? { blockedBy: admission.blockedBy } : {}),
        continuedAfterError: step.meta.continueOnError,
        error: admission,
      };
    }
    if (stepId !== undefined) {
      options.stepOutputs?.set(
        stepId,
        Object.freeze({
          id: stepId,
          node: step.node,
          status: 'failed',
          sensitive: isSensitiveStep,
        }),
      );
    }
    let output: NodeResult<TOutputData> | undefined;
    try {
      if (isNodeExecutionError(error)) {
        output = validateNodeOutput<TOutputData>(error.output, step.node);
        if (
          !isPrivateStep &&
          stepId !== undefined &&
          output?.data !== undefined
        ) {
          try {
            output.data = snapshotStepData(
              step.node,
              output.data,
            ) as TOutputData;
          } catch {
            output.data = sanitizeReportValue(output.data).value as TOutputData;
          }
        }
      }
    } catch {
      output = undefined;
    }
    const reported = reportStepOutput(output, isPrivateStep);
    return {
      ...createStepResultBase(step, startedAt, phase, stepIndex),
      status: 'failed',
      continuedAfterError: step.meta.continueOnError,
      error: isPrivateStep
        ? redactSensitiveError(step.node, error, reported.output)
        : normalizeNodeExecutionError(error, step.node),
      ...reported,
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

function createNodeReportCollector(node: string): {
  collector: NodeReportCollector;
  close(isPrivateStep: boolean): Promise<NonNullable<StepRunResult['report']>>;
} {
  const traces = new Map<string, NodeReportTrace>();
  const captures: Array<Parameters<NodeReportCollector['onSnapshot']>[0]> = [];
  let accepting = true;

  return {
    collector: Object.freeze({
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
    async close(isPrivateStep): Promise<NonNullable<StepRunResult['report']>> {
      accepting = false;
      const closedTraces = Object.freeze([...traces.values()]);
      if (!captures.length) return Object.freeze({ traces: closedTraces });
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
            if (isPrivateStep)
              return { error: redactSensitiveError(node, error) };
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
        traces: closedTraces,
        ...(sources.length ? { sources: Object.freeze(sources) } : {}),
        ...(errors.length ? { collectionErrors: Object.freeze(errors) } : {}),
      });
    },
  };
}

async function parseNodeInput<TInput, TData, TContext>(
  node: NodeDefinition<TInput, TData, TContext>,
  input: Record<string, unknown>,
  inputRedactedPaths: readonly string[],
): Promise<TInput> {
  if (!node.inputSchema) {
    return input as TInput;
  }

  const name = node.name;
  const parsed = await node.inputSchema.safeParseAsync(input);
  if (!parsed.success) {
    // Zod refinements can quote values in both issue paths and messages.
    if (inputRedactedPaths.length) {
      const redactedPaths = Object.freeze([...inputRedactedPaths]);
      throw reportableStepError(
        () =>
          new NodeInputValidationError(
            `Node "${name}" input validation failed with sensitive input at ${redactedPaths.join(', ')}.`,
            { node: name, redactedPaths },
          ),
      );
    }
    throw NodeInputValidationError.fromZod(name, parsed.error);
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
    stepOutputs?: StepOutputStore;
    documentStepOutputs?: ReadonlyMap<string, StoredStepOutput>;
    signal?: AbortSignal;
    defaultTimeoutMs?: number;
    onTeardown?(node: string, teardown: NodeScopeTeardown): void;
  } = {},
): Promise<StepRunResult<TOutputData>> {
  step = {
    ...step,
    meta: Object.freeze({
      ...step.meta,
      ...(step.meta.sourceLocation && {
        sourceLocation: Object.freeze({ ...step.meta.sourceLocation }),
      }),
    }),
  };
  const phase =
    target.scope === 'case' ? target.case.phase : target.document.phase;
  const stepIndex =
    target.scope === 'case' ? target.case.stepIndex : target.document.stepIndex;

  const reportCollector = createNodeReportCollector(step.node);
  const events: TestRunReportOperationEvent[] = [];
  const scopeId =
    target.scope === 'case' ? target.case.runId : target.document.documentRunId;
  let result: StepRunResult<TOutputData> | undefined;
  const lookup = (id: string) =>
    execution.stepOutputs?.get(id) ?? execution.documentStepOutputs?.get(id);
  let isPrivateStep = Boolean(step.meta.sensitive);
  if (
    !isPrivateStep &&
    (execution.stepOutputs?.size || execution.documentStepOutputs?.size)
  ) {
    try {
      step.stepReferences ??= collectStepReferenceFields(step.input);
      isPrivateStep = step.stepReferences.some(({ parts }) =>
        parts.some(
          (part) => typeof part !== 'string' && lookup(part.id)?.sensitive,
        ),
      );
    } catch {
      // A directly submitted input with unreadable references has unknown sensitivity.
      isPrivateStep = true;
    }
  }
  let reportInput: unknown = isPrivateStep ? REDACTED : step.input;
  let inputRedactedPaths: readonly string[] = isPrivateStep ? ['$'] : [];

  try {
    result = await executeNode<TOutputData>(
      step,
      async (signal) => {
        const resolved = resolveStepInput(step, lookup);
        reportInput = resolved.reportInput;
        inputRedactedPaths = resolved.inputRedactedPaths ?? [];
        const input = await parseNodeInput(
          node,
          resolved.resolvedInput,
          inputRedactedPaths,
        );
        signal.throwIfAborted();
        const common = {
          input,
          $: step.meta,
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
            execution.onTeardown(
              step.node,
              isPrivateStep && typeof teardown === 'function'
                ? async () => {
                    try {
                      const released = await teardown();
                      if (released === undefined) return;
                      return {
                        reportPaths: reportPathsFromTeardown(released),
                        reportSources: structuredClone([
                          ...(released.reportSources ?? []),
                        ]),
                      };
                    } catch (error) {
                      throw redactSensitiveError(step.node, error);
                    }
                  }
                : teardown,
            );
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
        isPrivateStep,
        parentSignal: execution.signal,
        stepOutputs: execution.stepOutputs,
        defaultTimeoutMs: execution.defaultTimeoutMs,
        identity: {
          scopeId,
          stepId: `${scopeId}:${phase}:${stepIndex}`,
          node: step.node,
        },
        onEvent: (event) => events.push(event),
      },
    );
  } finally {
    const report = await reportCollector.close(isPrivateStep);
    if (result)
      result = {
        ...result,
        operations: Object.freeze({
          capturedAt: new Date().toISOString(),
          events: Object.freeze([...events]),
        }),
      };
    if (
      (report.traces.length ||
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
  result.input = reportInput;
  if (inputRedactedPaths.length) result.inputRedactedPaths = inputRedactedPaths;
  return result;
}
