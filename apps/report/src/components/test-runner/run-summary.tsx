import type { TestRunReportDump } from '@midscene/core';
import type { PlaywrightTasks } from '../../types';
import type { RunnerHealthStats } from './model';
import { StatusBadge } from './status-badge';
import { PassRing } from './studio-primitives';
import { TokenUsageTooltip } from './token-usage';
import { getRunTokenUsage } from './token-usage-model';
import { formatDuration, formatTimestamp } from './view-primitives';

export function RunOutcomeDetails({
  dump,
  recoveredCount,
  totalFileCount,
}: {
  dump: TestRunReportDump;
  recoveredCount: number;
  totalFileCount: number;
}) {
  return (
    <div className="runner-outcome-details">
      <header>
        <strong>Case results</strong>
        <span>
          {dump.projects.length} projects · {totalFileCount} files
        </span>
      </header>
      <dl>
        {[
          ['Passed', dump.summary.passed, 'success'],
          ['Failed', dump.summary.failed, 'danger'],
          ['Not run', dump.summary.notRun, 'neutral'],
        ].map(([label, value, tone]) => (
          <div key={label} className={`is-${tone}`}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {recoveredCount > 0 ? (
        <p>{recoveredCount} passed after retry · included in Passed</p>
      ) : null}
      {dump.status === 'failed' && !dump.summary.failed ? (
        <p>Run failed outside case execution.</p>
      ) : null}
    </div>
  );
}

export function RunSummary({
  dump,
  health,
  totalCaseCount,
  totalFileCount = dump.projects.reduce(
    (sum, project) => sum + project.documents.length,
    0,
  ),
  onReviewOutcome,
  reports,
}: {
  dump: TestRunReportDump;
  health: RunnerHealthStats;
  totalCaseCount: number;
  totalFileCount?: number;
  onReviewOutcome(): void;
  reports?: PlaywrightTasks[];
}): JSX.Element {
  const recoveredCount = Math.min(health.retryPassedCount, dump.summary.passed);
  const usage = getRunTokenUsage(dump.metrics);
  const tokenStatus = usage.status;
  const passRate = totalCaseCount
    ? Math.round((dump.summary.passed / totalCaseCount) * 100)
    : 0;
  const pillContent = (
    <>
      <PassRing
        passed={dump.summary.passed}
        failed={dump.summary.failed}
        notRun={dump.summary.notRun}
      />
      <span className="runner-pass-pill-ratio">
        <b>{dump.summary.passed}</b>/{totalCaseCount}
      </span>
      <span className="runner-pass-pill-label">Case passed</span>
      <strong className="runner-pass-pill-rate">{passRate}%</strong>
    </>
  );
  return (
    <section className="runner-overview-summary" aria-label="Run outcome">
      <div className="runner-outcome-morph">
        <span
          className="runner-pass-pill runner-outcome-placeholder"
          aria-hidden="true"
        >
          {pillContent}
        </span>
        <div className="runner-outcome-card">
          <button
            type="button"
            className="runner-pass-pill"
            onClick={onReviewOutcome}
            aria-label={[
              `Review case results: ${dump.summary.passed} of ${totalCaseCount} passed`,
              dump.status === 'failed' ? 'Run failed' : 'Run passed',
              `${dump.summary.passed} Passed, ${dump.summary.failed} Failed, ${dump.summary.notRun} Not run`,
              recoveredCount
                ? `${recoveredCount} of ${dump.summary.passed} passed Cases had earlier failed attempts.`
                : undefined,
            ]
              .filter(Boolean)
              .join('. ')}
          >
            {pillContent}
          </button>
          <div className="runner-outcome-card-body">
            <div className="runner-outcome-card-inner">
              <RunOutcomeDetails
                dump={dump}
                recoveredCount={recoveredCount}
                totalFileCount={totalFileCount}
              />
            </div>
          </div>
        </div>
      </div>
      {dump.status === 'failed' && !dump.summary.failed ? (
        <StatusBadge label="Run failed" tone="failed" />
      ) : null}
      <div className="runner-run-meta">
        <span>{formatDuration(dump.durationMs)}</span>
        <TokenUsageTooltip usage={usage} reports={reports} scope="run">
          <strong>
            {tokenStatus === 'unknown'
              ? '—'
              : new Intl.NumberFormat('en', {
                  notation: 'compact',
                  maximumFractionDigits: 0,
                }).format(dump.metrics.totalTokens)}
          </strong>
          token {tokenStatus === 'partial' ? '(partial)' : null}
        </TokenUsageTooltip>
        <span>{formatTimestamp(dump.startedAt)}</span>
      </div>
    </section>
  );
}
