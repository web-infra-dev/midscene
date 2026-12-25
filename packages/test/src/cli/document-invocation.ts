import {
  WorkflowExecutionFailure,
  decideRetry,
  documentRetryFacts,
  isResourceRecoveryError,
  resolveDocumentRetryPolicy,
  runDocumentAttempts,
  runWorkflowDocument,
} from '@midscene/core/internal/test-runner';
import type {
  CaseRunOutcome,
  StepExecutionInfo,
  StepRunResult,
  WorkflowDocumentExecutionResult,
  WorkflowDocumentRunResult,
} from '@midscene/core/internal/test-runner';
import { runWithConsoleLogScope } from '@midscene/shared/logger';
import { isFatalDeviceError } from '../errors';
import { scopeNodeConsole } from './console-scope';
import type { PreparedDocumentInvocation } from './execution-plan';
import type { TestReporterEvent } from './reporter-events';
import {
  writeCaseAttemptResult,
  writeWorkflowDocumentResult,
} from './result-store';
import type { LoadedExecutionProject } from './test-project';
import type { TestProjectCaseRunResult } from './types';

interface DocumentInvocationSinks {
  cases: TestProjectCaseRunResult[];
  documents: WorkflowDocumentRunResult[];
}

interface ExecuteDocumentInvocationOptions {
  isolatedContext?: boolean;
  setupTimeoutMs?: number;
  teardownTimeoutMs?: () => number;
  onUnresolvedResources?(): void;
  /** Classify failures by resource ownership, independently of notifications. */
  isProjectResourceFailure?(error: unknown): boolean;
  invocation: PreparedDocumentInvocation;
  project: LoadedExecutionProject<unknown>;
  projectContext: unknown;
  runDir: string;
  signal: AbortSignal;
  rootSignal: AbortSignal;
  shouldBail(): boolean;
  consumeRetryBudget?(): boolean;
  isProjectFatal(): boolean;
  markProjectFatal(): void;
  addFailedCases(count: number): void;
  onProgress(message: string): void;
  onEvent?(event: TestReporterEvent): void;
  onDocumentResult?(result: WorkflowDocumentRunResult): Promise<void>;
  sinks: DocumentInvocationSinks;
}

const stepPosition = (info: StepExecutionInfo) =>
  info.scope === 'case' ? info.case : info.document;

const formatStep = (info: StepExecutionInfo): string => {
  const position = stepPosition(info);
  const phase = position.phase === 'steps' ? 'step' : position.phase;
  return `${phase} ${position.stepIndex + 1}/${info.stepCount}: ${info.node}`;
};

const formatStepResult = (
  info: StepExecutionInfo,
  result: StepRunResult,
): string => {
  const indent = info.scope === 'case' ? '      ' : '    ';
  if (result.status === 'not-run')
    return `${indent}– ${formatStep(info)} (not run: ${result.notRunReason})`;
  const symbol = result.status === 'success' ? '✓' : '✗';
  const error = result.error ? ` — ${result.error.message}` : '';
  const continuation = result.continuedAfterError ? '; continuing' : '';
  return `${indent}${symbol} ${formatStep(info)} (${result.durationMs} ms)${error}${continuation}`;
};

const caseHasFatalError = (outcome: CaseRunOutcome): boolean =>
  (outcome.attempts ?? []).some(
    (attempt) =>
      [...attempt.beforeEach, ...attempt.steps, ...attempt.afterEach].some(
        (step) => step.error && isFatalDeviceError(step.error),
      ) ||
      (attempt.teardownErrors ?? []).some(isFatalDeviceError) ||
      !!attempt.executionErrors?.some(isResourceRecoveryError),
  );

const documentHasFatalError = (result: WorkflowDocumentRunResult): boolean =>
  [...result.beforeAll, ...result.afterAll].some(
    (step) => step.error && isFatalDeviceError(step.error),
  ) ||
  (result.teardownErrors ?? []).some(isFatalDeviceError) ||
  !!result.executionErrors?.some(isResourceRecoveryError);

// Only an explicit ownership signal can establish a Project-wide failure.
export const isSharedResourceFailure = (error: unknown): boolean => {
  const seen = new Set<object>();
  const pending: unknown[] = [error];
  while (pending.length && seen.size < 50) {
    const item = pending.pop();
    if (typeof item !== 'object' || item === null || seen.has(item)) continue;
    seen.add(item);
    const failure = item as {
      code?: string;
      cause?: unknown;
      errors?: unknown[];
    };
    if (failure.code === 'PROJECT_RESOURCE_ERROR') return true;
    if (failure.cause) pending.push(failure.cause);
    if (Array.isArray(failure.errors))
      pending.push(...failure.errors.slice(0, 50));
  }
  return false;
};

/** Execute prepared document policies through the shared retry boundary. */
export async function executeDocumentInvocation(
  options: ExecuteDocumentInvocationOptions,
): Promise<WorkflowDocumentExecutionResult | undefined> {
  const { invocation, project, sinks } = options;
  const isProjectResourceFailure =
    options.isProjectResourceFailure ?? (() => false);
  const { document } = invocation;
  const retry = resolveDocumentRetryPolicy(document.cases, invocation.retry);
  const documentRetry = retry.scope === 'document';
  const attempts: WorkflowDocumentExecutionResult[] = [];
  const fileSetup = invocation.bindings.documentSetup;
  const documentSetup = fileSetup
    ? {
        ...fileSetup,
        setup(ctx: Parameters<typeof fileSetup.setup>[0]) {
          const scope = {
            projectName: project.name,
            sourcePath: document.sourcePath,
            runId: ctx.document.documentRunId,
            phase: 'fileSetup',
          };
          return runWithConsoleLogScope(scope, async () => {
            try {
              return await fileSetup.setup({
                ...ctx,
                onTeardown(teardown) {
                  ctx.onTeardown(() =>
                    runWithConsoleLogScope(
                      { ...scope, phase: 'teardown' },
                      teardown,
                    ),
                  );
                },
              });
            } catch (error) {
              if (isProjectResourceFailure(error)) options.markProjectFatal();
              throw error;
            }
          });
        },
      }
    : undefined;

  options.onEvent?.({
    type: 'document-start',
    documentId: document.documentId,
    projectName: project.name,
    sourcePath: document.sourcePath,
    cases: document.cases.length,
  });

  await runDocumentAttempts(
    {
      ...retry,
      retry: documentRetry ? retry.count : 0,
      signal: options.signal,
      shouldStop: () => options.shouldBail() || options.isProjectFatal(),
    },
    async (documentAttemptIndex) => {
      if (documentRetry)
        options.onProgress(
          `    file attempt ${documentAttemptIndex + 1}/${retry.count + 1}: ${document.sourcePath}`,
        );
      const execution = await runWithConsoleLogScope(
        { projectName: project.name, sourcePath: document.sourcePath },
        () =>
          runWorkflowDocument(document, {
            plan: invocation.plan,
            documentAttemptIndex: documentRetry
              ? documentAttemptIndex
              : undefined,
            ...invocation.bindings,
            resolveNode: (name) =>
              scopeNodeConsole(invocation.bindings.resolveNode(name)),
            documentSetup,
            setupTimeoutMs: options.setupTimeoutMs,
            teardownTimeoutMs: options.teardownTimeoutMs,
            project,
            projectContext: options.projectContext,
            retry: documentRetry
              ? { ...retry, scope: 'case', count: 0 }
              : retry,
            consumeRetryBudget: documentRetry
              ? undefined
              : options.consumeRetryBudget,
            signal: options.signal,
            defaultTimeoutMs: invocation.defaultTimeoutMs,
            shouldStop: () =>
              options.rootSignal.aborted ||
              options.shouldBail() ||
              options.isProjectFatal(),
            stopReason: () =>
              options.rootSignal.aborted
                ? 'interrupted'
                : options.isProjectFatal()
                  ? 'fatal-error'
                  : 'bail',
            isFatalError: (run) =>
              [...run.beforeEach, ...run.steps, ...run.afterEach].some(
                (step) =>
                  step.error &&
                  (isFatalDeviceError(step.error) ||
                    isProjectResourceFailure(step.error)),
              ) ||
              (run.teardownErrors ?? []).some(
                (error) =>
                  isFatalDeviceError(error) || isProjectResourceFailure(error),
              ),
            onCaseStart: (collectedCase) => {
              options.onProgress(
                `    [case ${collectedCase.caseIndex + 1}/${document.cases.length}] ${collectedCase.definition.name}`,
              );
            },
            onStepStart: (info) => {
              options.onEvent?.({
                type: 'step-start',
                projectName: project.name,
                info,
              });
              const indent = info.scope === 'case' ? '      ' : '    ';
              options.onProgress(`${indent}→ ${formatStep(info)}`);
            },
            onStepResult: async (info, result) => {
              if (isProjectResourceFailure(result.error))
                options.markProjectFatal();
              await invocation.bindings.onStepResult?.(info, result);
              options.onProgress(formatStepResult(info, result));
              options.onEvent?.({
                type: 'step-end',
                projectName: project.name,
                info,
                result,
              });
            },
            onCaseResult: async (attempt) => {
              const maxAttempts = (attempt.retryDecision?.retryCount ?? 0) + 1;
              await writeCaseAttemptResult(
                options.runDir,
                project.projectId,
                document.documentId,
                attempt,
              );
              options.onProgress(
                `    ${attempt.status === 'success' ? '✓' : '✗'} case attempt ${attempt.attemptIndex + 1}/${maxAttempts}: ${attempt.name} (${attempt.durationMs} ms)`,
              );
              if (!documentRetry)
                options.onEvent?.({
                  type: 'case-attempt-end',
                  attempt,
                  maxAttempts,
                });
            },
            onCaseOutcome: (outcome) => {
              if (documentRetry)
                options.onEvent?.({
                  type: 'case-progress',
                  outcome,
                  documentAttemptIndex,
                });
              else options.onEvent?.({ type: 'case-end', outcome });
              if (
                outcome.attempts?.some(
                  (attempt) =>
                    [
                      ...attempt.beforeEach,
                      ...attempt.steps,
                      ...attempt.afterEach,
                    ].some((step) => isProjectResourceFailure(step.error)) ||
                    attempt.teardownErrors?.some(isProjectResourceFailure),
                )
              )
                options.markProjectFatal();
              if (!options.isolatedContext && caseHasFatalError(outcome))
                options.markProjectFatal();
              if (!documentRetry && outcome.status === 'failed')
                options.addFailedCases(1);
            },
            onDocumentResult: options.onDocumentResult,
          }),
      ).catch(async (error: unknown) => {
        if (error instanceof WorkflowExecutionFailure) {
          const partial = error.result as WorkflowDocumentExecutionResult;
          const resourceOnly =
            error.errors.length > 0 &&
            error.errors.every(
              (failure) =>
                isResourceRecoveryError(failure) ||
                partial.document.hostErrors?.some(
                  (host) =>
                    host.phase === 'cleanup' &&
                    (host.error === failure ||
                      (host.error instanceof Error &&
                        host.error.cause === failure)),
                ),
            );
          // Legacy recovery failures stop context reuse. Isolated file failures
          // are checked for unresolved resources below; publication still throws.
          if (resourceOnly) {
            if (
              !options.isolatedContext &&
              error.errors.some(isResourceRecoveryError)
            )
              options.markProjectFatal();
            return partial;
          }
          if (documentRetry)
            partial.document.retryDecision = decideRetry({
              scope: 'document',
              retryCount: retry.count,
              attemptIndex: documentAttemptIndex,
              status: 'failed',
              infrastructureError: true,
            });
          attempts.push(partial);
          sinks.documents.push(partial.document);
          sinks.cases.push(
            ...partial.cases.map((outcome) => ({
              ...outcome,
              documentId: document.documentId,
              documentRunId: partial.document.documentRunId,
            })),
          );
          try {
            for (const outcome of partial.cases)
              for (const attempt of outcome.attempts ?? [])
                await writeCaseAttemptResult(
                  options.runDir,
                  project.projectId,
                  document.documentId,
                  attempt,
                );
            await writeWorkflowDocumentResult(options.runDir, partial.document);
          } catch (publicationError) {
            throw new WorkflowExecutionFailure(partial, [
              ...error.errors,
              publicationError,
            ]);
          }
        }
        throw error;
      });

      if (!options.isolatedContext && documentHasFatalError(execution.document))
        options.markProjectFatal();
      if (
        [
          ...execution.document.beforeAll,
          ...execution.document.afterAll,
          ...(execution.document.hostErrors ?? []).map(({ error }) => ({
            error,
          })),
          ...(execution.document.teardownErrors ?? []).map((error) => ({
            error,
          })),
        ].some(({ error }) => isProjectResourceFailure(error))
      )
        options.markProjectFatal();
      const facts = documentRetryFacts(execution);
      // Legacy files reuse their Project context. Isolated files may continue
      // after settled local cleanup failure; unresolved ownership stops dispatch.
      if (facts.cleanupPending || facts.operationPending) {
        options.markProjectFatal();
        options.onUnresolvedResources?.();
      } else if (facts.cleanupFailed && !options.isolatedContext)
        options.markProjectFatal();
      let decision = decideRetry({
        ...facts,
        scope: 'document',
        retryCount: retry.count,
        attemptIndex: documentAttemptIndex,
        fatalError: options.isProjectFatal() || facts.fatalError,
        interrupted: options.signal.aborted || options.rootSignal.aborted,
        shouldStop: options.shouldBail(),
      });
      if (
        documentRetry &&
        decision.decision === 'retry' &&
        options.consumeRetryBudget &&
        !options.consumeRetryBudget()
      ) {
        decision = decideRetry({
          ...facts,
          scope: 'document',
          retryCount: retry.count,
          attemptIndex: documentAttemptIndex,
          fatalError: options.isProjectFatal() || facts.fatalError,
          interrupted: options.signal.aborted || options.rootSignal.aborted,
          shouldStop: options.shouldBail(),
          retryBudgetExhausted: true,
        });
      }
      if (documentRetry) execution.document.retryDecision = decision;
      if (documentRetry && decision.decision === 'retry')
        options.onEvent?.({
          type: 'document-retry',
          document: execution.document,
          maxAttempts: retry.count + 1,
        });
      attempts.push(execution);
      sinks.cases.push(
        ...execution.cases.map((outcome) => ({
          ...outcome,
          documentId: document.documentId,
          documentRunId: execution.document.documentRunId,
        })),
      );
      sinks.documents.push(execution.document);
      // Per-attempt callbacks publish incremental facts; seal the final retry
      // decision after callback-driven interruption/bail has been observed.
      try {
        for (const outcome of execution.cases)
          for (const attempt of outcome.attempts ?? [])
            await writeCaseAttemptResult(
              options.runDir,
              project.projectId,
              document.documentId,
              attempt,
            );
        await writeWorkflowDocumentResult(options.runDir, execution.document);
      } catch (error) {
        execution.document.status = 'failed';
        execution.document.hostErrors = [
          ...(execution.document.hostErrors ?? []),
          { phase: 'publication', error },
        ];
        if (documentRetry)
          execution.document.retryDecision = decideRetry({
            scope: 'document',
            retryCount: retry.count,
            attemptIndex: documentAttemptIndex,
            status: 'failed',
            infrastructureError: true,
          });
        throw new WorkflowExecutionFailure(execution, [error]);
      }
      return decision.decision === 'retry' ? 'failed' : undefined;
    },
  );

  const final = attempts.at(-1);
  if (!final) return;
  if (documentRetry)
    for (const outcome of final.cases)
      options.onEvent?.({
        type: 'case-end',
        outcome,
        documentRetries: attempts.length - 1,
      });
  const failedCases = final.cases.filter(
    (item) => item.status === 'failed',
  ).length;
  options.onEvent?.({
    type: 'document-end',
    document: final.document,
    cases: final.cases,
    durationMs: attempts.reduce(
      (total, attempt) => total + attempt.document.durationMs,
      0,
    ),
  });
  if (documentRetry && failedCases) options.addFailedCases(failedCases);
  else if (final.document.status === 'failed' && failedCases === 0)
    options.addFailedCases(Math.max(1, failedCases));
  return final;
}
