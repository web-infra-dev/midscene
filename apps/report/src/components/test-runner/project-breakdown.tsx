import { Tooltip } from 'antd';
import { type ReactNode, useId } from 'react';
import { ErrorCards } from './error-card';
import {
  type RunnerCaseView,
  type RunnerVisualIndex,
  caseRecoveredAfterFailure,
  getCaseFailure,
  getCaseSearchMatch,
} from './model';
import { OverviewCaseSteps } from './overview-case-steps';
import { OverviewEmptyState } from './overview-empty-state';
import {
  type FileBreakdown,
  type OverviewSort,
  type OverviewSorting,
  type ProjectBreakdown,
  fileAttention,
  fileDisplayName,
  getOverviewCaseSummary,
  getOverviewProjectStatus,
  projectDisplayName,
} from './overview-model';
import { PassRing, StudioIcon } from './studio-primitives';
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
  const failedAttemptCount = item.testCase.attempts.filter(
    (attempt) => attempt.status === 'failed',
  ).length;
  const attention =
    item.status === 'not-run'
      ? item.testCase.notRunReason || 'Not run'
      : item.status === 'passed' && !item.firstPass
        ? `${failedAttemptCount} earlier failed ${failedAttemptCount === 1 ? 'attempt' : 'attempts'}`
        : '-';
  const attentionLabel =
    item.status === 'not-run'
      ? 'Not run'
      : caseRecoveredAfterFailure(item)
        ? `${failedAttemptCount} ${failedAttemptCount === 1 ? 'retry' : 'retries'}`
        : '-';
  return (
    <>
      <tr
        className={`runner-file-case-row${displayMode === 'detailed' ? ' is-detailed' : ''}`}
        data-case-key={item.key}
      >
        <th scope="row" colSpan={2}>
          <button
            type="button"
            className="runner-case-open"
            onClick={() => onOpen(item, failure?.id)}
            aria-label={`Open ${item.testCase.name} in project ${item.project.name}${failure ? ' at the failed Step' : ''} · ${caseStatusLabel(item.status, !item.firstPass)}`}
          >
            <StepStatus
              recovered={caseRecoveredAfterFailure(item)}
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
            {item.testCase.attempts.length > 1 ? (
              <small>{item.testCase.attempts.length} Retry</small>
            ) : null}
            {summary ? (
              <span
                className={`runner-case-inline-summary is-${summary.tone}`}
                title={summary.message}
              >
                <em>{summary.label}</em> {summary.message}
              </span>
            ) : null}
          </button>
          {searchMatch &&
          searchMatch.label !== 'Case name' &&
          searchMatch.label !== 'Project' ? (
            <span
              className="runner-case-search-match"
              title={searchMatch.snippet}
            >
              {searchMatch.label}: {searchMatch.snippet}
            </span>
          ) : null}
        </th>
        <td>
          <AttentionText label={attentionLabel} details={attention} />
        </td>
        <td className="runner-file-duration">
          <time>
            {item.testCase.attempts.length
              ? formatDuration(item.durationMs)
              : '—'}
          </time>
        </td>
      </tr>
      {displayMode === 'detailed' ? (
        <tr className="runner-case-evidence-row">
          <td colSpan={4}>
            <OverviewCaseSteps item={item} onOpen={onOpen} scale={stepScale} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function FileRows({
  view,
  expanded,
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
            aria-expanded={expanded}
            aria-controls={expanded ? id : undefined}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${item.sourceKind === 'agent' ? 'source report' : 'file'} ${name}`}
            onClick={onToggle}
          >
            <span
              className={`runner-file-chevron${expanded ? ' is-expanded' : ''}`}
              aria-hidden="true"
            >
              <StudioIcon name="chevron" />
            </span>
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
              ) : item.totalCaseCount === undefined ? (
                <small>Case count unknown · Collection failed</small>
              ) : !item.cases.length ? (
                <small>No cases collected</small>
              ) : null}
            </span>
          </button>
        </th>
        <td className="runner-file-pass-rate">
          {item.totalCaseCount ? (
            <>
              <span>{item.passedCount}</span>
              <span className="runner-file-case-total">
                {' / '}
                {item.totalCaseCount}
              </span>{' '}
              passed
            </>
          ) : (
            '—'
          )}
          <span
            className="runner-file-bar"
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
        </td>
        <td>
          {item.hasScopeError ? (
            <Tooltip title={attention} trigger={['hover', 'focus']}>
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
          ) : (
            <AttentionText label={attentionLabel} details={attention} />
          )}
        </td>
        <td className="runner-file-duration">
          {formatDuration(item.durationMs)}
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
                />
              ) : null}
              {!cases.length ? (
                <p className="runner-file-empty">
                  {filtered && item.cases.length
                    ? `No cases match these filters.${item.hasScopeError ? ' File errors are shown above.' : ''}`
                    : item.totalCaseCount === undefined
                      ? 'Cases could not be collected. File errors are shown above.'
                      : 'No cases were collected for this file.'}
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
  projectSorts?: ReadonlyMap<string, OverviewSorting>;
  stepScale?: number;
  query: string;
  headerControls?: ReactNode;
  onSortChange?(projectKey: string, value: OverviewSort): void;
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
        const status = getOverviewProjectStatus(item);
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
                  total={item.cases.length}
                  failed={status === 'failed'}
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
