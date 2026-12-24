import type {
  TestRunReportAttempt,
  TestRunReportDump,
  TestRunReportError,
  TestRunReportRetryDecision,
  TestRunReportStep,
} from '@midscene/core';
import { getStepIssueTitle } from './issue-presentation';

export interface ReportIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  /** Marks node-emitted step warnings so presentation never treats their code as a built-in runner code. */
  origin?: 'step-warning';
  code: string;
  message: string;
  title?: string;
  label?: string;
  error?: TestRunReportError;
  context?: Record<string, unknown>;
  relatedStepIds?: string[];
  projectId?: string;
  documentId?: string;
  caseId?: string;
  scopeId?: string;
}

const rank = { error: 0, warning: 1, info: 2 };
export const sortIssues = (issues: readonly ReportIssue[]) =>
  [...issues].sort((a, b) => rank[a.severity] - rank[b.severity]);

/** Aggregate children are independent failures; a cause is part of one failure. */
export function splitIssue(issue: ReportIssue): ReportIssue[] {
  if (
    issue.severity === 'info' ||
    issue.error?.name !== 'AggregateError' ||
    !issue.error.errors?.length
  )
    return [issue];
  return issue.error.errors.flatMap((error, index) =>
    splitIssue({
      ...issue,
      id: `${issue.id}:${index}`,
      message: error.message,
      error,
      context: {
        ...issue.context,
        aggregateError: { ...issue.error, errors: undefined },
      },
    }),
  );
}

function collectStepWarnings(step: TestRunReportStep): ReportIssue[] {
  if (step.status === 'not-run') return [];
  return (step.warnings ?? []).flatMap((warning, index) => {
    const title = warning.title?.trim();
    if (!title) return [];
    const code = warning.code?.trim() || 'STEP_WARNING';
    const message = warning.message?.trim() ?? '';
    return [
      {
        id: `${step.id}:warning:${index}`,
        severity: 'warning' as const,
        origin: 'step-warning' as const,
        code,
        title,
        message,
      },
    ];
  });
}

function collectEvidenceIssues(step: TestRunReportStep): ReportIssue[] {
  if (step.status === 'not-run') return [];
  const evidenceIssues: ReportIssue[] = [];
  for (const [index, error] of (
    step.evidenceCollection?.errors ?? []
  ).entries())
    evidenceIssues.push({
      id: `${step.id}:evidence:${index}`,
      severity: 'warning',
      code: error.code ?? 'EVIDENCE_COLLECTION_FAILED',
      message: error.message,
      error,
    });
  if (step.agentDetailDiagnostic)
    evidenceIssues.push({
      id: `${step.id}:reference`,
      severity: 'warning',
      code: 'AGENT_DETAIL_UNAVAILABLE',
      message: step.agentDetailDiagnostic,
    });
  if (
    step.evidenceCollection &&
    step.evidenceCollection.status !== 'complete' &&
    !evidenceIssues.some((issue) => issue.severity === 'warning')
  )
    evidenceIssues.push({
      id: `${step.id}:partial`,
      severity: 'warning',
      code: 'PARTIAL_EVIDENCE',
      message: 'Execution evidence is incomplete at the capture boundary.',
      context: { capturedAt: step.evidenceCollection.capturedAt },
    });
  if (step.evidenceCollection?.capturedAt)
    for (const issue of evidenceIssues)
      if (issue.severity === 'warning')
        issue.context = {
          ...issue.context,
          capturedAt: step.evidenceCollection.capturedAt,
        };
  return evidenceIssues;
}

export function getStepIssues(
  step: TestRunReportStep,
  blockedStepCount = 0,
): ReportIssue[] {
  const issues: ReportIssue[] = [];
  if (step.status === 'not-run')
    issues.push({
      id: `${step.id}:not-run`,
      severity: 'info',
      code: 'NOT_RUN',
      message: step.notRunReason,
      error: step.error,
      relatedStepIds: step.blockedBy ? [step.blockedBy] : [],
    });
  else if (step.error)
    issues.push({
      id: `${step.id}:execution`,
      severity: 'error',
      code: step.error.code ?? step.error.name,
      title: getStepIssueTitle(step, blockedStepCount),
      message: step.error.message,
      error: step.error,
    });
  issues.push(...collectStepWarnings(step), ...collectEvidenceIssues(step));
  const collection = step.metrics?.collection;
  if (
    step.status !== 'not-run' &&
    collection &&
    collection.status !== 'complete'
  ) {
    const captureFailure = issues.find(
      (issue) =>
        issue.id.includes(':evidence:') &&
        step.evidenceCollection?.modelUsageUnavailable,
    );
    if (captureFailure) {
      captureFailure.title = 'Execution details and model usage are incomplete';
      captureFailure.message +=
        ' Model usage for this step could not be fully collected.';
      captureFailure.context = {
        ...captureFailure.context,
        modelUsage: step.metrics,
      };
    } else
      issues.push({
        id: `${step.id}:metrics`,
        severity: 'warning',
        code:
          collection.status === 'partial'
            ? 'PARTIAL_MODEL_METRICS'
            : 'MODEL_METRICS_UNKNOWN',
        message: 'Model usage for this step could not be fully collected.',
        context: { ...collection },
      });
  }
  const captureFailure = issues.find((issue) =>
    issue.id.includes(':evidence:'),
  );
  if (captureFailure && step.agentDetailDiagnostic) {
    captureFailure.context = {
      ...captureFailure.context,
      executionDetail: step.agentDetailDiagnostic,
    };
    const referenceIndex = issues.findIndex((issue) =>
      issue.id.endsWith(':reference'),
    );
    if (referenceIndex >= 0) issues.splice(referenceIndex, 1);
  }
  return issues.flatMap(splitIssue);
}

type IssueInput = Pick<TestRunReportDump, 'projects'> &
  Partial<
    Pick<TestRunReportDump, 'diagnostics' | 'metrics' | 'executionMetrics'>
  >;
type IssueScope = Pick<
  TestRunReportAttempt,
  | 'cleanup'
  | 'teardownErrors'
  | 'pendingOperations'
  | 'retryDecision'
  | 'hostErrors'
>;
type IssueOwner = Pick<
  ReportIssue,
  'projectId' | 'documentId' | 'caseId' | 'scopeId' | 'label'
>;

/** Cleanup failures keep their owner; waiting warnings follow a known blocker. */
export function collectReportIssues(dump: IssueInput) {
  const nodes = new Map<string, ReportIssue[]>();
  const others: ReportIssue[] = [];
  const coveredOperations = new Set<string>();
  const pending = new Map<string, ReportIssue>();
  const scopeOwners = new Map<string, Partial<ReportIssue>>();
  const explainedMetricReasons = new Set<string>();
  const ownedExecutions = new Set<string>();
  const addIssue = (issue: ReportIssue) => others.push(...splitIssue(issue));
  const addSteps = (steps: readonly TestRunReportStep[]) => {
    const blockedCounts = new Map<string, number>();
    for (const step of steps)
      if (step.status === 'not-run' && step.blockedBy)
        blockedCounts.set(
          step.blockedBy,
          (blockedCounts.get(step.blockedBy) ?? 0) + 1,
        );
    for (const step of steps) {
      if (nodes.has(step.id)) continue;
      nodes.set(step.id, getStepIssues(step, blockedCounts.get(step.id)));
      for (const reason of step.metrics?.collection?.reasons ?? [])
        explainedMetricReasons.add(reason);
      for (const detail of step.agentDetails ?? [])
        ownedExecutions.add(detail.executionId);
    }
  };
  const addError = (
    id: string,
    error: TestRunReportError,
    owner: Partial<ReportIssue>,
  ) => {
    const blockedByStepId =
      error.code === 'RESOURCE_RECOVERY_TIMEOUT'
        ? (error.details?.value as { blockedByStepId?: string } | undefined)
            ?.blockedByStepId
        : undefined;
    const issue: ReportIssue = {
      id,
      severity: 'error',
      code: error.code ?? error.name,
      message: error.message,
      error,
      ...(blockedByStepId ? { relatedStepIds: [blockedByStepId] } : {}),
      ...owner,
    };
    const stepIssues = blockedByStepId ? nodes.get(blockedByStepId) : undefined;
    if (stepIssues) {
      if (
        !stepIssues.some(
          (item) => item.code === issue.code && item.message === issue.message,
        )
      )
        stepIssues.push(issue);
    } else addIssue(issue);
  };
  const addScope = (
    scope: IssueScope,
    owner: IssueOwner,
    scopeName: 'Project' | 'Document' | 'Case',
  ) => {
    const {
      cleanup,
      teardownErrors: errors,
      pendingOperations: operations,
      retryDecision: retry,
    } = scope;
    const cleanupOwner = {
      ...owner,
      label: `${owner.label} · ${scopeName} cleanup`,
    };
    if (cleanup?.status === 'pending' || cleanup?.status === 'failed') {
      if (cleanup.operationId) coveredOperations.add(cleanup.operationId);
      for (const ref of cleanup.blockingOperations ?? [])
        coveredOperations.add(ref.operationId);
      addIssue({
        id: `cleanup:${owner.scopeId}`,
        severity: cleanup.status === 'failed' ? 'error' : 'warning',
        code:
          cleanup.status === 'failed'
            ? 'RESOURCE_CLEANUP_FAILED'
            : 'RESOURCE_CLEANUP_PENDING',
        title:
          cleanup.status === 'failed'
            ? `${scopeName} resource cleanup failed`
            : `${scopeName} resource cleanup has not finished`,
        message:
          cleanup.error?.message ??
          (cleanup.status === 'failed'
            ? 'Resource cleanup failed.'
            : 'Cleanup has not finished. Resources remain quarantined.'),
        error: cleanup.error,
        context: {
          capturedAt: cleanup.capturedAt,
          blockingOperations: cleanup.blockingOperations,
        },
        relatedStepIds: cleanup.blockingOperations?.flatMap((ref) =>
          ref.stepId ? [ref.stepId] : [],
        ),
        ...cleanupOwner,
      });
    } else {
      for (const [index, error] of (errors ?? []).entries())
        addError(`cleanup:${owner.scopeId}:${index}`, error, cleanupOwner);
    }
    for (const ref of operations ?? [])
      if (!pending.has(ref.operationId))
        pending.set(ref.operationId, {
          id: `operation:${ref.operationId}`,
          severity: 'warning',
          code: 'OPERATION_PENDING',
          message: 'An operation is still running at this snapshot.',
          context: { ...ref },
          relatedStepIds: ref.stepId ? [ref.stepId] : [],
          ...cleanupOwner,
        });
    const blockers = cleanup?.blockingOperations ?? operations ?? [];
    const reasons: Partial<
      Record<TestRunReportRetryDecision['reason'], string>
    > = {
      'cleanup-pending': 'resource cleanup is still pending',
      'cleanup-failed': 'resource cleanup failed',
      'operation-pending': 'an operation is still running',
      'fatal-error': 'the device encountered a fatal error',
      interrupted: 'the run was interrupted',
      bail: 'the stop policy ended the run',
      'infrastructure-error': 'the test environment failed',
    };
    const reason = retry && reasons[retry.reason];
    if (
      retry?.decision === 'stop' &&
      retry.attemptIndex < retry.retryCount &&
      reason
    )
      others.push({
        id: `retry:${owner.scopeId}`,
        severity: 'warning',
        code: 'RETRY_STOPPED',
        title: `${retry.scope === 'case' ? 'Case' : 'Document'} retries stopped because ${reason}`,
        message: `${retry.attemptIndex + 1} of ${retry.retryCount + 1} allowed attempts ran. The remaining attempts were not started.`,
        relatedStepIds: blockers.flatMap((ref) =>
          ref.stepId ? [ref.stepId] : [],
        ),
        ...owner,
        label: owner.label ? `${owner.label} · Retry` : undefined,
      });
    for (const [index, host] of (scope.hostErrors ?? []).entries()) {
      if (host.phase === 'cleanup' && scope.cleanup?.status === 'failed')
        continue;
      addError(`host:${owner.scopeId}:${index}`, host.error, {
        ...owner,
        label: `${owner.label} · ${host.phase}`,
      });
    }
  };
  for (const project of dump.projects) {
    const projectOwner = {
      projectId: project.projectId,
      scopeId: project.projectId,
      label: `Project ${project.name}`,
    };
    scopeOwners.set(project.projectId, projectOwner);
    if (project.lifecycle?.setupError)
      addError(
        `setup:${project.projectId}`,
        project.lifecycle.setupError,
        projectOwner,
      );
    if (project.lifecycle) addScope(project.lifecycle, projectOwner, 'Project');
    for (const [index, item] of project.collectionErrors.entries())
      addError(`collection:${project.projectId}:${index}`, item.error, {
        ...projectOwner,
        label: `${project.name} · ${item.sourcePath}`,
      });
    for (const document of project.documents) {
      const owner = {
        projectId: project.projectId,
        documentId: document.documentId,
        ...(document.cases.length === 1
          ? { caseId: document.cases[0].caseId }
          : {}),
        label: `${project.name} · ${document.sourcePath}`,
      };
      for (const attempt of document.attempts ?? [document]) {
        const scopeId = attempt.documentRunId ?? attempt.documentId;
        scopeOwners.set(scopeId, { ...owner, scopeId });
        const label = `${owner.label}${attempt.attemptIndex === undefined ? '' : ` · File attempt ${attempt.attemptIndex + 1}`}`;
        addSteps([...attempt.beforeAll, ...attempt.afterAll]);
        addScope(attempt, { ...owner, scopeId, label }, 'Document');
      }
      for (const testCase of document.cases)
        for (const attempt of testCase.attempts) {
          const label = `${owner.label} · ${testCase.name} · Attempt ${attempt.attemptIndex + 1}`;
          const scope = {
            ...owner,
            caseId: testCase.caseId,
            scopeId: attempt.attemptId,
            label,
          };
          scopeOwners.set(attempt.attemptId, scope);
          addSteps([
            ...attempt.beforeEach,
            ...attempt.steps,
            ...attempt.afterEach,
          ]);
          addScope(attempt, scope, 'Case');
        }
    }
  }
  for (const [operationId, issue] of pending)
    if (!coveredOperations.has(operationId)) others.push(issue);

  for (const [index, diagnostic] of (dump.diagnostics ?? []).entries()) {
    const details = diagnostic.error?.details?.value;
    const scopeId =
      diagnostic.scopeId ??
      (details &&
      typeof details === 'object' &&
      'scopeId' in details &&
      typeof details.scopeId === 'string'
        ? details.scopeId
        : undefined);
    const issue: ReportIssue = {
      id: `diagnostic:${index}`,
      severity:
        diagnostic.code === 'run-infrastructure-error'
          ? 'error'
          : diagnostic.level,
      code: diagnostic.code,
      message: diagnostic.message,
      error: diagnostic.error,
      ...scopeOwners.get(scopeId ?? ''),
      scopeId,
      label: scopeOwners.get(scopeId ?? '')?.label ?? 'Report collection',
      context: {
        scopeId,
        executionId: diagnostic.executionId,
        sourcePaths: diagnostic.sourcePaths,
      },
    };
    const stepIssues = diagnostic.stepId
      ? nodes.get(diagnostic.stepId)
      : undefined;
    if (stepIssues) {
      if (diagnostic.executionId) ownedExecutions.add(diagnostic.executionId);
      // The step already contains the human-readable reference/collection issue.
      if (stepIssues.some((item) => item.id.endsWith(':not-run'))) continue;
      const existing = stepIssues.find(
        (item) =>
          (['agent-detail-unresolved', 'agent-detail-unavailable'].includes(
            diagnostic.code,
          ) &&
            item.id.endsWith(':reference')) ||
          (['agent-detail-unresolved', 'agent-detail-unavailable'].includes(
            diagnostic.code,
          ) &&
            item.context?.executionDetail) ||
          item.message === diagnostic.error?.message ||
          item.message === diagnostic.message,
      );
      if (existing) {
        const records = (existing.context?.diagnostics ?? []) as unknown[];
        existing.context = {
          ...existing.context,
          diagnostics: [
            ...records,
            {
              code: diagnostic.code,
              ...issue.context,
            },
          ],
        };
        continue;
      }
      stepIssues.push({ ...issue, label: undefined });
    } else {
      for (const candidate of splitIssue(issue))
        if (
          !others.some(
            (item) =>
              scopeId &&
              item.scopeId === scopeId &&
              item.error &&
              candidate.error &&
              JSON.stringify(item.error) === JSON.stringify(candidate.error),
          )
        )
          others.push(candidate);
    }
  }
  const collection = dump.metrics?.collection;
  const unownedUsage = Object.entries(dump.executionMetrics ?? {}).some(
    ([executionId, metrics]) =>
      !ownedExecutions.has(executionId) &&
      metrics.collection?.status !== 'complete',
  );
  const unexplainedReasons =
    collection?.reasons.filter(
      (reason) => !explainedMetricReasons.has(reason),
    ) ?? [];
  if (
    dump.metrics &&
    collection?.status !== 'complete' &&
    (unownedUsage || unexplainedReasons.length || !explainedMetricReasons.size)
  )
    others.push({
      id: 'metrics',
      severity: 'warning',
      code:
        collection?.status === 'partial'
          ? 'PARTIAL_MODEL_METRICS'
          : 'MODEL_METRICS_UNKNOWN',
      message:
        collection?.status === 'partial'
          ? 'Model metrics are partial; collected values may undercount usage.'
          : 'Model usage is unknown.',
      context: collection
        ? { ...collection, reasons: unexplainedReasons }
        : undefined,
    });
  for (let index = others.length - 1; index >= 0; index--) {
    const issue = others[index];
    if (issue.severity === 'error') continue;
    const blockers = [...new Set(issue.relatedStepIds)];
    if (blockers.length !== 1 || !nodes.has(blockers[0])) continue;
    nodes.get(blockers[0])!.push(issue);
    others.splice(index, 1);
  }
  return { nodes, others: sortIssues(others) };
}

export type ReportIssues = ReturnType<typeof collectReportIssues>;

export const getRunIssues = (issues: ReportIssues) =>
  issues.others.filter((issue) => !issue.projectId);

export const getProjectIssues = (issues: ReportIssues, projectId: string) =>
  issues.others.filter(
    (issue) => issue.projectId === projectId && !issue.caseId,
  );

export const getCaseIssues = (
  issues: ReportIssues,
  owner: { projectId: string; documentId: string; caseId: string },
  scopeIds: ReadonlySet<string | undefined>,
) =>
  issues.others.filter(
    (issue) =>
      issue.projectId === owner.projectId &&
      issue.documentId === owner.documentId &&
      issue.caseId === owner.caseId &&
      scopeIds.has(issue.scopeId),
  );
