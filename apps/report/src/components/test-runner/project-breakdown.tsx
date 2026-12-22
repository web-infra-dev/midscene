import { Tooltip } from 'antd';
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ErrorCards } from './error-card';
import {
  type RunnerCaseView,
  type RunnerVisualIndex,
  getCaseFailure,
  getCaseSearchMatch,
} from './model';
import {
  OverviewCaseFilmstrip,
  OverviewCaseSteps,
  getCaseVisualFrames,
} from './overview-case-steps';
import { OverviewEmptyState } from './overview-empty-state';
import {
  type FileBreakdown,
  type ProjectBreakdown,
  fileAttention,
  fileDisplayName,
  getOverviewCaseSummary,
  isFileExpandable,
  projectDisplayName,
} from './overview-model';
import { DisclosureChevron, PassRing } from './studio-primitives';
import {
  type RunnerCaseDisplayMode,
  StepStatus,
  caseStatusLabel,
  formatDuration,
} from './view-primitives';

function AttentionText({ label, details }: { label: string; details: string }) {
  return (
    <Tooltip
      title={details === '-' ? undefined : details}
      trigger={['hover', 'focus']}
      mouseEnterDelay={0}
      mouseLeaveDelay={0}
    >
      <span
        className="runner-file-attention"
        aria-label={details}
        tabIndex={label !== details ? 0 : undefined}
      >
        {label}
      </span>
    </Tooltip>
  );
}

function CaseRows({
  item,
  visualIndex,
  displayMode,
  stepScale,
  query,
  onOpen,
}: {
  item: RunnerCaseView;
  visualIndex: RunnerVisualIndex;
  displayMode: RunnerCaseDisplayMode;
  stepScale?: number;
  query: string;
  onOpen(item: RunnerCaseView, stepId?: string): void;
}) {
  const failure = getCaseFailure(item.testCase);
  const summary = getOverviewCaseSummary(item);
  const searchMatch = query.trim()
    ? getCaseSearchMatch(item, query)
    : undefined;
  const retryCount = item.testCase.attempts.length - 1;
  const retryLabel =
    retryCount > 0
      ? `${retryCount} ${retryCount === 1 ? 'retry' : 'retries'}`
      : '';
  const row = useRef<HTMLTableRowElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (displayMode !== 'detailed' || !row.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    // Parsing an Agent dump is synchronous. Defer it until the row approaches the viewport.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setNearViewport(true);
        observer.disconnect();
      },
      { root: row.current.closest('.runner-main'), rootMargin: '200px 0px' },
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [displayMode]);
  const frames = useMemo(
    () =>
      displayMode === 'detailed' && nearViewport
        ? getCaseVisualFrames(item, visualIndex)
        : [],
    [displayMode, nearViewport, item, visualIndex],
  );
  return (
    <tr
      className={`runner-file-case-row${displayMode === 'detailed' ? ' is-detailed' : ''}`}
      ref={row}
      data-case-key={item.key}
      onClick={(event) => {
        if (
          !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest('button, a')
        )
          return;
        onOpen(item, failure?.id);
      }}
    >
      <th scope="row" colSpan={2}>
        <button
          type="button"
          className="runner-case-open"
          onClick={() => onOpen(item, failure?.id)}
          aria-label={`Open ${item.testCase.name} in project ${item.project.name}${failure ? ' at the failed Step' : ''} · ${caseStatusLabel(item.status, !item.firstPass)}`}
        >
          <StepStatus
            status={
              item.status === 'passed'
                ? 'success'
                : item.status === 'failed'
                  ? 'failed'
                  : 'not-run'
            }
          />
          <span className="runner-case-name" title={item.testCase.name}>
            {item.testCase.name}
          </span>
          {retryLabel ? <small>{retryLabel}</small> : null}
          {summary ? (
            <span
              className={`runner-case-inline-summary is-${summary.tone}`}
              title={summary.message}
            >
              <em>{summary.label}</em>
              <span>{summary.message}</span>
            </span>
          ) : null}
        </button>
        {searchMatch &&
        searchMatch.label !== 'Case name' &&
        searchMatch.label !== 'Source file' &&
        searchMatch.label !== 'Project' ? (
          <span
            className="runner-case-search-match"
            title={searchMatch.snippet}
          >
            {searchMatch.label}: {searchMatch.snippet}
          </span>
        ) : null}
        {displayMode === 'detailed' ? (
          <OverviewCaseSteps item={item} onOpen={onOpen} scale={stepScale} />
        ) : null}
      </th>
      <td>
        {item.status === 'not-run' ? (
          <AttentionText
            label="Not run"
            details={item.testCase.notRunReason || 'Not run'}
          />
        ) : (
          retryLabel
        )}
      </td>
      {displayMode === 'detailed' && frames.length > 0 ? (
        <td className="runner-case-filmstrip-cell">
          <OverviewCaseFilmstrip item={item} frames={frames} onOpen={onOpen} />
        </td>
      ) : null}
      <td className="runner-file-duration">
        {item.testCase.attempts.length > 0 ? (
          <time>{formatDuration(item.durationMs)}</time>
        ) : null}
      </td>
    </tr>
  );
}

function FileRows({
  view,
  expanded: requestedExpanded,
  onToggle,
  displayMode,
  visualIndex,
  stepScale,
  query,
  filtered,
  onOpen,
}: {
  view: FileBreakdown;
  expanded: boolean;
  onToggle(): void;
  displayMode: RunnerCaseDisplayMode;
  visualIndex: RunnerVisualIndex;
  stepScale?: number;
  query: string;
  filtered: boolean;
  onOpen(item: RunnerCaseView, stepId?: string): void;
}) {
  const { item, cases } = view;
  const id = useId();
  const name = fileDisplayName(item);
  const expandable = isFileExpandable(item);
  const expanded = expandable && requestedExpanded;
  const attention = fileAttention(item);
  const attentionLabel = fileAttention(item, true);
  return (
    <tbody
      className={`runner-file-group${expanded ? ' is-expanded' : ''}`}
      data-file-key={item.key}
    >
      <tr className="runner-file-row">
        <th scope="row">
          <button
            type="button"
            className="runner-file-toggle"
            disabled={!expandable}
            aria-expanded={expandable ? expanded : undefined}
            aria-controls={expanded ? id : undefined}
            aria-label={
              expandable
                ? `${expanded ? 'Collapse' : 'Expand'} ${item.sourceKind === 'agent' ? 'source report' : 'file'} ${name}`
                : name
            }
            onClick={onToggle}
          >
            <DisclosureChevron />
            <StepStatus
              status={
                item.status === 'passed'
                  ? 'success'
                  : item.status === 'failed'
                    ? 'failed'
                    : 'not-run'
              }
            />
            <span className="runner-file-identity">
              <span className="runner-file-path" title={item.sourcePath}>
                {name}
              </span>
              {item.sourceKind === 'agent' ? (
                <small>Source report · Agent report</small>
              ) : null}
            </span>
          </button>
        </th>
        <td className="runner-file-pass-rate">
          {item.totalCaseCount ? (
            <>
              <span>
                {item.passedCount}
                <span className="runner-file-case-total">
                  {' '}
                  / {item.totalCaseCount}
                </span>{' '}
                passed
              </span>
              <span
                className="runner-file-bar"
                role="img"
                aria-label={`${item.passedCount} passed, ${item.failedCount} failed, ${item.notRunCount} not run`}
              >
                <span
                  style={{ flexGrow: item.passedCount }}
                  className="is-success"
                />
                <span
                  style={{ flexGrow: item.failedCount }}
                  className="is-failed"
                />
                <span style={{ flexGrow: item.notRunCount }} />
              </span>
            </>
          ) : (
            <span className="runner-file-empty">
              {item.totalCaseCount === undefined
                ? 'Case count unknown'
                : 'No cases collected'}
            </span>
          )}
        </td>
        <td className="runner-file-outcomes">
          {item.hasScopeError && !expanded ? (
            <Tooltip
              title={attention}
              trigger={['hover', 'focus']}
              mouseEnterDelay={0}
              mouseLeaveDelay={0}
            >
              <button
                type="button"
                className="runner-file-error-toggle"
                onClick={onToggle}
                aria-label={`${expanded ? 'Hide' : 'Show'} file errors for ${name}`}
                aria-expanded={expanded}
              >
                {attentionLabel}
              </button>
            </Tooltip>
          ) : !item.hasScopeError && attentionLabel !== '-' ? (
            <AttentionText label={attentionLabel} details={attention} />
          ) : null}
        </td>
        <td className="runner-file-duration">
          {item.durationMs !== undefined
            ? formatDuration(item.durationMs)
            : null}
        </td>
      </tr>
      {expanded ? (
        <>
          <tr className="runner-file-content-anchor" id={id}>
            <td colSpan={4}>
              {item.issues.length ? (
                <ErrorCards
                  issues={item.issues}
                  label={`File ${name} issues`}
                  variant="row"
                />
              ) : null}
              {filtered && item.cases.length > 0 && !cases.length ? (
                <p className="runner-file-empty">
                  No cases match these filters.
                </p>
              ) : null}
            </td>
          </tr>
          {cases.map((testCase) => (
            <CaseRows
              key={testCase.key}
              item={testCase}
              visualIndex={visualIndex}
              displayMode={displayMode}
              stepScale={stepScale}
              query={query}
              onOpen={onOpen}
            />
          ))}
        </>
      ) : null}
    </tbody>
  );
}

export function ProjectBreakdownTree({
  projects,
  visualIndex,
  caseDisplayMode,
  expandedFileKeys,
  stepScale,
  query,
  headerControls,
  onToggleFile,
  hasActiveFilters,
  onResetFilters,
  onOpenCase,
}: {
  projects: ProjectBreakdown[];
  visualIndex: RunnerVisualIndex;
  caseDisplayMode: RunnerCaseDisplayMode;
  expandedFileKeys: ReadonlySet<string>;
  stepScale?: number;
  query: string;
  headerControls?: ReactNode;
  onToggleFile(key: string): void;
  hasActiveFilters: boolean;
  onResetFilters(): void;
  onOpenCase(item: RunnerCaseView, stepId?: string): void;
}): JSX.Element {
  if (!projects.length)
    return (
      <div className="runner-empty-results">
        <OverviewEmptyState
          title={
            hasActiveFilters
              ? 'No matching projects'
              : 'No projects in this report'
          }
          description={
            hasActiveFilters
              ? 'Try a different project, file or case name.'
              : 'This run did not collect any projects.'
          }
          onReset={hasActiveFilters ? onResetFilters : undefined}
        />
      </div>
    );
  return (
    <div className="runner-project-tables">
      {projects.map(({ item, files }) => {
        const name = projectDisplayName(item);
        return (
          <section
            className="runner-project-section"
            key={item.key}
            aria-label={`Project ${name}`}
          >
            <header className="runner-project-heading">
              <div className="runner-project-title">
                <h2 title={name}>{name}</h2>
                <PassRing
                  passed={item.passedCount}
                  failed={item.failedCount}
                  notRun={item.notRunCount}
                />
                {item.project.projectId.endsWith('legacy-yaml') ? (
                  <small>
                    Legacy YAML
                    {item.project.platform ? ` · ${item.project.platform}` : ''}
                  </small>
                ) : null}
                {item.files.length > 0 &&
                item.files.every((file) => file.sourceKind === 'agent') ? (
                  <small>Agent report</small>
                ) : null}
              </div>
              <span className="runner-project-meta">
                {item.files.length} files · {item.cases.length} cases ·{' '}
                {formatDuration(
                  item.files.reduce(
                    (sum, file) => sum + (file.durationMs ?? 0),
                    0,
                  ),
                )}
              </span>
              {headerControls}
            </header>
            {item.issues.length ? (
              <ErrorCards
                issues={item.issues}
                label={`Project ${name} issues`}
              />
            ) : null}
            <section
              className="runner-file-table-scroll"
              aria-label={`Files in ${name}`}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: The scroll region must support horizontal keyboard scrolling.
              tabIndex={0}
            >
              <table
                className="runner-file-table"
                aria-label={`${name} files and cases`}
              >
                <colgroup>
                  <col className="runner-file-name-col" />
                  <col className="runner-file-rate-col" />
                  <col className="runner-file-attention-col" />
                  <col className="runner-file-time-col" />
                </colgroup>

                {files.map((file) => (
                  <FileRows
                    key={file.item.key}
                    view={file}
                    expanded={expandedFileKeys.has(file.item.key)}
                    onToggle={() => onToggleFile(file.item.key)}
                    displayMode={caseDisplayMode}
                    visualIndex={visualIndex}
                    stepScale={stepScale}
                    query={query}
                    filtered={hasActiveFilters}
                    onOpen={onOpenCase}
                  />
                ))}
              </table>
              {!files.length ? (
                <OverviewEmptyState
                  title={
                    hasActiveFilters
                      ? 'No matching cases'
                      : 'No files in this project'
                  }
                  description={
                    hasActiveFilters
                      ? 'Try another status or search term.'
                      : 'This project did not collect any files.'
                  }
                  onReset={hasActiveFilters ? onResetFilters : undefined}
                />
              ) : null}
            </section>
          </section>
        );
      })}
    </div>
  );
}
