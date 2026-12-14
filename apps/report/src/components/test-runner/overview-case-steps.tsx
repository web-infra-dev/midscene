import { getCaseWorkspaceStepGroups } from './case-workspace-model';
import { type RunnerCaseView, getCaseTokenSummary } from './model';
import { formatDuration } from './view-primitives';

const summaryDuration = (duration: number) =>
  duration < 1000
    ? `${duration}ms`
    : duration < 60000
      ? `${(duration / 1000).toFixed(1)}s`
      : formatDuration(duration);

const finalSteps = (item: RunnerCaseView) =>
  getCaseWorkspaceStepGroups(item, item.finalAttempt).flatMap(
    (group) => group.steps,
  );

// One duration scale for the whole run, so equal durations have equal widths.
export function getOverviewStepScale(cases: readonly RunnerCaseView[]): number {
  let largest = 0;
  for (const item of cases) {
    const steps = finalSteps(item);
    const variable = steps.reduce(
      (sum, step) => sum + (step.durationMs ?? 0) ** 0.6,
      0,
    );
    largest = Math.max(
      largest,
      variable / Math.max(420 - steps.length * 5, 40),
    );
  }
  return largest ? 1 / largest : 1;
}

export function OverviewCaseSteps({
  item,
  onOpen,
  scale = getOverviewStepScale([item]),
}: {
  item: RunnerCaseView;
  scale?: number;
  onOpen(item: RunnerCaseView, stepId?: string): void;
}) {
  const steps = finalSteps(item);
  const tokens = getCaseTokenSummary(item.testCase);
  return (
    <div className="runner-overview-case-steps">
      <span className="runner-step-bars" aria-label={`${steps.length} steps`}>
        {steps.map((step, index) => (
          <button
            type="button"
            key={step.id}
            className={`is-${step.status}${step.phase === 'steps' ? '' : ' is-hook'}`}
            style={{
              width: `${(3 + scale * (step.durationMs ?? 0) ** 0.6).toFixed(1)}px`,
            }}
            title={`#${index + 1} ${step.node} · ${formatDuration(step.status === 'not-run' ? undefined : step.durationMs)}`}
            aria-label={`Open step ${index + 1}: ${step.node}`}
            onClick={() => onOpen(item, step.id)}
          />
        ))}
      </span>
      <span>
        {summaryDuration(
          steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0),
        )}{' '}
        · {steps.length} steps
        {item.testCase.attempts.length > 1
          ? ` · ${item.testCase.attempts.length} attempts`
          : ''}{' '}
        ·{' '}
        {steps.filter((step) => (step.metrics?.modelCallCount ?? 0) > 0).length}{' '}
        AI call
        {tokens.status === 'unknown' || tokens.totalTokens > 0 ? (
          <>
            {' · '}
            {tokens.status === 'unknown'
              ? '—'
              : new Intl.NumberFormat('en', { notation: 'compact' })
                  .format(tokens.totalTokens)
                  .toLowerCase()}{' '}
            token
          </>
        ) : null}
      </span>
    </div>
  );
}
