import type { TestRunReportAttempt, TestRunReportDump } from '@midscene/core';
import { type ReactNode, cloneElement, isValidElement, useMemo } from 'react';
import type { PlaywrightTasks } from '../../types';
import { AttemptSelect } from './attempt-select';
import {
  type RunnerCaseView,
  caseRecoveredAfterFailure,
  flattenAttemptSteps,
  getCaseTokenSummary,
} from './model';
import { ReportHeader } from './report-header';
import { SingleCaseRunInfo } from './single-case-run-info';
import { RecoveryWarning, StatusBadge } from './status-badge';
import { TokenUsageTooltip } from './token-usage';
import { CaseStatus } from './view-primitives';

export function CaseWorkspaceHeader({
  item,
  onBack,
  standaloneRun,
  reports,
  caseNavigation,
  children,
  controls,
  right,
}: {
  item: RunnerCaseView;
  backLabel: string;
  onBack(): void;
  standaloneRun?: TestRunReportDump;
  reports?: PlaywrightTasks[];
  caseNavigation?: ReactNode;
  children?: ReactNode;
  controls?: ReactNode;
  right?: ReactNode;
  selectedAttempt?: TestRunReportAttempt;
}): JSX.Element {
  const tokens = getCaseTokenSummary(item.testCase);
  const details = useMemo(
    () =>
      item.testCase.attempts
        .flatMap(flattenAttemptSteps)
        .filter((step) => step.status !== 'not-run')
        .flatMap((step) => step.agentDetails ?? []),
    [item.testCase],
  );
  return (
    <section className="runner-detail-case-header">
      <ReportHeader
        onBack={standaloneRun ? undefined : onBack}
        right={right}
        breadcrumbs={
          <div className="runner-case-heading-inline">
            <span className="runner-studio-slash">/</span>
            <CaseStatus status={item.status} quiet />
            {standaloneRun?.status === 'failed' && item.status !== 'failed' ? (
              <StatusBadge label="Run failed" tone="failed" />
            ) : null}
            <h1
              title={`${item.project.name}${item.project.platform ? ` · ${item.project.platform}` : ''} · ${item.document.sourcePath}`}
            >
              {isValidElement(caseNavigation)
                ? cloneElement(caseNavigation, {
                    caseName: item.testCase.name,
                  } as { caseName: string })
                : item.testCase.name}
            </h1>
            {caseRecoveredAfterFailure(item) ? <RecoveryWarning /> : null}
          </div>
        }
      >
        {controls}
        <div className="runner-case-meta">
          <TokenUsageTooltip
            usage={tokens}
            reports={reports}
            details={details}
            scope="case"
          >
            <span
              title={
                tokens.status === 'unknown'
                  ? 'Token usage unavailable'
                  : `${tokens.totalTokens.toLocaleString()} tokens`
              }
            >
              {tokens.status === 'unknown'
                ? '—'
                : new Intl.NumberFormat('en', {
                    notation: 'compact',
                    maximumFractionDigits: 0,
                  }).format(tokens.totalTokens)}{' '}
              token {tokens.status === 'partial' ? '(partial)' : null}
            </span>
          </TokenUsageTooltip>
        </div>
      </ReportHeader>
      {standaloneRun && (
        <SingleCaseRunInfo dump={standaloneRun} reports={reports} />
      )}
      {children}
    </section>
  );
}

export function CaseExecutionToolbar({
  item,
  selectedAttempt,
  selectedDocumentAttemptIndex,
  onSelectAttempt,
  onSelectDocumentAttempt,
  stepSummary,
  viewSwitch,
}: {
  viewSwitch: ReactNode;
  item: RunnerCaseView;
  selectedAttempt?: TestRunReportAttempt;
  selectedDocumentAttemptIndex?: number;
  onSelectAttempt(attempt: TestRunReportAttempt): void;
  onSelectDocumentAttempt?(attemptIndex: number): void;
  stepSummary?: {
    total: number;
    passed: number;
    failed: number;
    timeout: number;
    notRun?: number;
  };
}): JSX.Element {
  const visibleStepSummary = stepSummary ?? {
    total: 0,
    passed: 0,
    failed: 0,
    timeout: 0,
  };

  return (
    <div className="runner-case-run-bar">
      <div className="runner-execution-controls">
        {viewSwitch}

        <AttemptSelect
          item={item}
          selectedAttempt={selectedAttempt}
          selectedDocumentAttemptIndex={selectedDocumentAttemptIndex}
          onSelectAttempt={onSelectAttempt}
          onSelectDocumentAttempt={onSelectDocumentAttempt}
        />
      </div>
      <dl className="runner-case-step-summary">
        <div>
          <dt>Total steps</dt>
          <dd>{visibleStepSummary.total}</dd>
        </div>
        <div className="is-passed">
          <dt>Success</dt>
          <dd>{visibleStepSummary.passed}</dd>
        </div>
        <div className="is-failed">
          <dt>Failed</dt>
          <dd>{visibleStepSummary.failed}</dd>
        </div>
        <div className="is-timeout">
          <dt>Timeout</dt>
          <dd>{visibleStepSummary.timeout}</dd>
        </div>
        <div>
          <dt>Not run</dt>
          <dd>{visibleStepSummary.notRun ?? 0}</dd>
        </div>
      </dl>
    </div>
  );
}
