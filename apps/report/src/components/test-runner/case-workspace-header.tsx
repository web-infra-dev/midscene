import type { TestRunReportAttempt, TestRunReportDump } from '@midscene/core';
import {
  type ReactNode,
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PlaywrightTasks } from '../../types';
import { maxInlineAttempts } from './attempt-select';
import { CaseTitleBar, isTextOverflowing } from './case-title-bar';
import {
  type RunnerCaseView,
  flattenAttemptSteps,
  getCaseTokenSummary,
} from './model';
import { ReportHeader } from './report-header';
import { StatusBadge } from './status-badge';
import { TokenUsageTooltip } from './token-usage';
import { getRunTokenUsage } from './token-usage-model';
import { CaseStatus } from './view-primitives';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function CaseWorkspaceHeader({
  item,
  onBack,
  standaloneRun,
  reports,
  caseNavigation,
  children,
  controls,
  selectedAttempt,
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
  const { attempts } = item.testCase;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [headerTitleTruncated, setHeaderTitleTruncated] = useState(false);
  const caseName = item.testCase.name;

  useIsomorphicLayoutEffect(() => {
    const heading = headingRef.current;
    if (!heading || !caseName.trim()) {
      setHeaderTitleTruncated(false);
      return;
    }

    const measure = () => {
      const target =
        heading.querySelector<HTMLElement>('.runner-case-trigger-title') ??
        heading;
      setHeaderTitleTruncated(isTextOverflowing(target, caseName));
    };

    measure();

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(measure)
        : undefined;
    const target =
      heading.querySelector<HTMLElement>('.runner-case-trigger-title') ??
      heading;
    observer?.observe(target);
    if (target !== heading) observer?.observe(heading);
    const headerBar = heading.closest('.runner-studio-header');
    if (headerBar) observer?.observe(headerBar);

    window.addEventListener('resize', measure);
    let cancelled = false;
    document.fonts?.ready
      ?.then(() => {
        if (!cancelled) measure();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [caseName, Boolean(caseNavigation)]);

  const showsFinalCaseAttempt =
    (item.document.attempts?.length ?? 0) <= 1 &&
    attempts.length > 0 &&
    (attempts.length <= maxInlineAttempts ||
      selectedAttempt?.attemptId === item.finalAttempt?.attemptId);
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
            {item.status !== 'not-run' && !showsFinalCaseAttempt ? (
              <CaseStatus status={item.status} quiet />
            ) : null}
            {standaloneRun?.status === 'failed' && item.status !== 'failed' ? (
              <StatusBadge label="Run failed" tone="failed" />
            ) : null}
            <h1
              ref={headingRef}
              title={`${caseName} · ${item.project.name}${item.project.platform ? ` · ${item.project.platform}` : ''} · ${item.document.sourcePath}`}
            >
              {isValidElement(caseNavigation)
                ? cloneElement(caseNavigation, {
                    caseName,
                  } as { caseName: string })
                : caseName}
            </h1>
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
            <span title={`${tokens.totalTokens.toLocaleString()} tokens`}>
              {new Intl.NumberFormat('en', {
                notation: 'compact',
                maximumFractionDigits: 0,
              }).format(tokens.totalTokens)}{' '}
              token {tokens.status === 'partial' ? '(partial)' : null}
            </span>
          </TokenUsageTooltip>
        </div>
      </ReportHeader>
      {headerTitleTruncated ? <CaseTitleBar name={caseName} /> : null}
      {children}
    </section>
  );
}
