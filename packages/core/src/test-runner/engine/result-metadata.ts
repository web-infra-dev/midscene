import type {
  TestRunReportPhaseResult,
  TestRunReportRetryDecision,
} from '../../test-run-report';
import {
  isFatalDeviceError,
  isNonRetryableWorkflowError,
  isResourceRecoveryError,
} from '../errors';
import type {
  CaseRunResult,
  StepRunResult,
  WorkflowDocumentExecutionResult,
  WorkflowDocumentRunResult,
} from './types';

export function attemptErrors(
  result: CaseRunResult | WorkflowDocumentRunResult,
): unknown[] {
  const steps =
    'steps' in result
      ? [...result.beforeEach, ...result.steps, ...result.afterEach]
      : [...result.beforeAll, ...result.afterAll];
  return [
    ...steps.flatMap((step) => (step.error ? [step.error] : [])),
    ...('hostErrors' in result
      ? (result.hostErrors ?? []).map(({ error }) => error)
      : []),
    ...(result.executionErrors ?? []),
    ...(result.teardownErrors ?? []),
  ];
}

export function documentRetryFacts(execution: WorkflowDocumentExecutionResult) {
  const owners = [
    execution.document,
    ...execution.cases.flatMap((outcome) => outcome.attempts ?? []),
  ];
  const errors = owners.flatMap(attemptErrors);
  return {
    status:
      execution.document.status === 'failed' ||
      execution.cases.some((item) => item.status !== 'success')
        ? ('failed' as const)
        : ('success' as const),
    errors,
    cleanupPending: owners.some((owner) => owner.cleanup?.status === 'pending'),
    operationPending: owners.some((owner) => !!owner.pendingOperations?.length),
    cleanupFailed: owners.some(
      (owner) =>
        owner.cleanup?.status === 'failed' ||
        !!owner.teardownErrors?.length ||
        ('hostErrors' in owner &&
          owner.hostErrors?.some(({ phase }) => phase === 'cleanup')),
    ),
    fatalError:
      errors.some(isFatalDeviceError) ||
      owners.some(
        (owner) =>
          owner.executionErrors?.some(isResourceRecoveryError) ||
          owner.retryDecision?.reason === 'fatal-error',
      ),
  };
}

export function phaseResult(
  plannedStepCount: number,
  steps: readonly StepRunResult[],
): TestRunReportPhaseResult {
  const executedStepCount = steps.filter(
    (step) => step.status !== 'not-run',
  ).length;
  return {
    plannedStepCount,
    executedStepCount,
    status:
      plannedStepCount === 0
        ? 'not-required'
        : steps.some((step) => step.status === 'failed')
          ? 'failed'
          : executedStepCount < plannedStepCount
            ? 'not-run'
            : 'success',
  };
}

/** Facts at the retry boundary, separate from the eventual cleanup outcome. */
export function decideRetry(options: {
  scope: 'case' | 'document';
  retryCount: number;
  attemptIndex: number;
  status: 'success' | 'failed';
  cleanupPending?: boolean;
  cleanupFailed?: boolean;
  operationPending?: boolean;
  infrastructureError?: boolean;
  fatalError?: boolean;
  interrupted?: boolean;
  shouldStop?: boolean;
  retryBudgetExhausted?: boolean;
  errors?: readonly unknown[];
}): TestRunReportRetryDecision {
  const reason = options.infrastructureError
    ? 'infrastructure-error'
    : options.cleanupPending
      ? 'cleanup-pending'
      : options.cleanupFailed
        ? 'cleanup-failed'
        : options.operationPending
          ? 'operation-pending'
          : options.fatalError
            ? 'fatal-error'
            : options.interrupted
              ? 'interrupted'
              : options.shouldStop
                ? 'bail'
                : options.status === 'success'
                  ? 'passed'
                  : options.errors?.some(isNonRetryableWorkflowError)
                    ? 'non-retryable-error'
                    : options.attemptIndex >= options.retryCount ||
                        options.retryBudgetExhausted
                      ? 'budget-exhausted'
                      : 'attempt-failed';
  return {
    scope: options.scope,
    retryCount: options.retryCount,
    attemptIndex: options.attemptIndex,
    decision: reason === 'attempt-failed' ? 'retry' : 'stop',
    reason,
  };
}
