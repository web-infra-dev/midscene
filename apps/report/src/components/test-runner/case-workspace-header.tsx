import type { TestRunReportAttempt, TestRunReportDump } from '@midscene/core';
import { type ReactNode, cloneElement, isValidElement, useMemo } from 'react';
import type { PlaywrightTasks } from '../../types';
import {
  type RunnerCaseView,
  caseRecoveredAfterFailure,
  flattenAttemptSteps,
  getCaseTokenSummary,
} from './model';
import { ReportHeader } from './report-header';
import { RecoveryWarning, StatusBadge } from './status-badge';
import { TokenUsageTooltip } from './token-usage';
import { getRunTokenUsage } from './token-usage-model';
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
  const tokens = standaloneRun
    ? getRunTokenUsage(standaloneRun.metrics)
    : getCaseTokenSummary(item.testCase);
  const details = useMemo(
    () =>
      standaloneRun
        ? undefined
        : item.testCase.attempts
            .flatMap(flattenAttemptSteps)
            .filter((step) => step.status !== 'not-run')
            .flatMap((step) => step.agentDetails ?? []),
    [item.testCase, standaloneRun],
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
            scope={standaloneRun ? 'run' : 'case'}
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
      {children}
    </section>
  );
}
