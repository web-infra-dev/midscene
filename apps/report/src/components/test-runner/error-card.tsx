import { CopyOutlined } from '@ant-design/icons';
import { Drawer, Modal } from 'antd';
import { useRef, useState } from 'react';
import { ErrorDetails, hasErrorDetails } from './error-details';
import { getIssuePresentation } from './issue-presentation';
import { type ReportIssue, sortIssues, splitIssue } from './issues';
import { StudioIcon } from './studio-primitives';
import { ReportValue } from './view-primitives';

function ErrorCard({
  issue,
  navigableStepIds,
  currentStepId,
  onNavigate,
}: {
  issue: ReportIssue;
  navigableStepIds?: ReadonlySet<string>;
  currentStepId?: string;
  onNavigate?(): void;
}): JSX.Element {
  const { title, message, reasons } = getIssuePresentation(issue);
  const { reasons: _reasons, ...context } = issue.context ?? {};
  const hasContext = Object.keys(context).length > 0;
  const summary = `${issue.message}\n${message ?? ''}`;
  const hasDetails = Boolean(
    hasContext || (issue.error && hasErrorDetails(issue.error, summary)),
  );
  const links = [...new Set(issue.relatedStepIds)].filter(
    (id) => id !== currentStepId && navigableStepIds?.has(id),
  );
  const [copyState, setCopyState] = useState('Copy issue details');
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(JSON.stringify(issue, null, 2));
      setCopyState('Copied issue details');
    } catch {
      setCopyState('Copy issue details failed');
    }
  };
  return (
    <article
      className={`runner-error-card is-${issue.severity}`}
      data-issue-code={issue.code}
    >
      <div className="runner-error-content">
        <span className="runner-error-icon" aria-hidden="true" />
        <strong>{title}</strong>
        {issue.label ? (
          <span className="runner-error-label">{issue.label}</span>
        ) : null}
      </div>
      <button
        type="button"
        title={copyState}
        aria-label={copyState}
        onClick={copy}
      >
        <CopyOutlined />
      </button>
      {message || reasons.length || hasDetails || links.length ? (
        <div className="runner-error-body">
          {message ? <p>{message}</p> : null}
          {reasons.length ? (
            <ul className="runner-error-reasons">
              {reasons.slice(0, 2).map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : null}
          {reasons.length > 2 ? (
            <details className="runner-error-reasons-more">
              <summary>
                <span className="when-closed">
                  Show {reasons.length - 2} more reasons
                </span>
                <span className="when-open">Hide additional reasons</span>
              </summary>
              <ul className="runner-error-reasons">
                {reasons.slice(2).map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {hasDetails ? (
            <details className="runner-error-details">
              <summary>details</summary>
              <div className="runner-error-details-body">
                {issue.error ? (
                  <ErrorDetails
                    error={issue.error}
                    hideMessage
                    summaryMessage={summary}
                  />
                ) : null}
                {hasContext ? <ReportValue value={{ value: context }} /> : null}
              </div>
            </details>
          ) : null}
          {links.map((id) => (
            <a
              key={id}
              href={`#runner-step=${encodeURIComponent(id)}`}
              onClick={onNavigate}
            >
              View blocking step
            </a>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function InlineRowIssueDetail({ issue }: { issue: ReportIssue }): JSX.Element {
  const { title, message, reasons } = getIssuePresentation(issue);
  const { reasons: _reasons, ...context } = issue.context ?? {};
  const hasContext = Object.keys(context).length > 0;
  const summary = `${issue.message}\n${message ?? ''}`;
  const hasDetails = Boolean(
    hasContext || (issue.error && hasErrorDetails(issue.error, summary)),
  );
  const [copyState, setCopyState] = useState('Copy issue details');
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(JSON.stringify(issue, null, 2));
      setCopyState('Copied issue details');
    } catch {
      setCopyState('Copy issue details failed');
    }
  };
  return (
    <div className="runner-issue-row-detail">
      <div className="runner-issue-row-detail-head">
        <strong>{issue.label ? `${title} · ${issue.label}` : title}</strong>
        <button
          type="button"
          title={copyState}
          aria-label={copyState}
          onClick={copy}
        >
          <CopyOutlined />
        </button>
      </div>
      {message ? (
        <p className="runner-issue-row-detail-message">{message}</p>
      ) : null}
      {reasons.length ? (
        <ul className="runner-error-reasons">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {hasDetails ? (
        <div className="runner-issue-row-detail-extra">
          {issue.error ? (
            <ErrorDetails
              error={issue.error}
              hideMessage
              summaryMessage={summary}
            />
          ) : null}
          {hasContext ? <ReportValue value={{ value: context }} /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function ErrorCards({
  issues,
  label,
  compact = false,
  variant = 'inline',
  navigableStepIds,
  currentStepId,
}: {
  issues: readonly ReportIssue[];
  label: string;
  compact?: boolean;
  variant?: 'inline' | 'toast' | 'row';
  navigableStepIds?: ReadonlySet<string>;
  currentStepId?: string;
}): JSX.Element | null {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const containerRef = useRef<HTMLElement>(null);
  const visibleIssues = sortIssues(issues.flatMap(splitIssue)).filter(
    (issue) => issue.severity !== 'info',
  );
  const [first] = visibleIssues;
  if (!first || (variant === 'toast' && dismissed)) return null;
  const summary =
    compact || variant === 'toast' || variant === 'row'
      ? getIssuePresentation(first)
      : undefined;
  const renderCard = (issue: ReportIssue, onNavigate?: () => void) => (
    <ErrorCard
      key={issue.id}
      issue={issue}
      navigableStepIds={navigableStepIds}
      currentStepId={currentStepId}
      onNavigate={onNavigate}
    />
  );
  const drawer = (
    <Drawer
      title={`${label} (${visibleIssues.length})`}
      aria-label={`${label} (${visibleIssues.length})`}
      placement="right"
      width={800}
      rootClassName="runner-issue-drawer"
      rootStyle={{ position: 'fixed' }}
      getContainer={() =>
        containerRef.current?.closest<HTMLElement>('.test-runner-report') ??
        document.body
      }
      open={drawerOpen}
      onClose={() => setDrawerOpen(false)}
      closeIcon={
        <span className="runner-issue-drawer-close" aria-hidden="true" />
      }
    >
      <div className="runner-issue-drawer-list">
        {visibleIssues.map((issue) =>
          renderCard(issue, () => setDrawerOpen(false)),
        )}
      </div>
    </Drawer>
  );

  if (variant === 'row' && summary) {
    return (
      <section
        ref={containerRef}
        className="runner-issue-row"
        aria-label={label}
      >
        <button
          type="button"
          className={`runner-issue-row-button is-${first.severity}`}
          data-issue-code={first.code}
          aria-haspopup="dialog"
          aria-expanded={modalOpen}
          onClick={() => setModalOpen(true)}
        >
          <span
            className={`runner-step-status ${first.severity === 'warning' ? 'is-warning' : 'is-failed'}`}
            aria-hidden="true"
          >
            <StudioIcon name="close" />
          </span>
          <span className="runner-issue-row-title" title={summary.title}>
            ({summary.title})
          </span>
          {summary.message ? (
            <span className="runner-issue-row-message" title={summary.message}>
              {summary.message}
            </span>
          ) : null}
          {visibleIssues.length > 1 ? (
            <span className="runner-issue-row-count">
              +{visibleIssues.length - 1}
            </span>
          ) : null}
        </button>
        <Modal
          open={modalOpen}
          centered
          footer={null}
          width={640}
          title={
            visibleIssues.length > 1
              ? `${label} (${visibleIssues.length})`
              : summary.title
          }
          rootClassName="runner-issue-modal"
          getContainer={() =>
            containerRef.current?.closest<HTMLElement>('.test-runner-report') ??
            document.body
          }
          onCancel={() => setModalOpen(false)}
          closeIcon={
            <span className="runner-issue-drawer-close" aria-hidden="true" />
          }
        >
          <div className="runner-issue-modal-list">
            {visibleIssues.map((issue) => (
              <InlineRowIssueDetail key={issue.id} issue={issue} />
            ))}
          </div>
        </Modal>
      </section>
    );
  }

  if (variant === 'toast' && summary) {
    const { reasons: _reasons, ...context } = first.context ?? {};
    const hasDetails =
      visibleIssues.length > 1 ||
      summary.reasons.length > 0 ||
      Object.keys(context).length > 0 ||
      Boolean(
        first.error &&
          hasErrorDetails(
            first.error,
            `${first.message}\n${summary.message ?? ''}`,
          ),
      );
    return (
      <section
        ref={containerRef}
        className="runner-issue-toast"
        aria-label={label}
      >
        <article
          className={`runner-issue-toast-card is-${first.severity}`}
          data-issue-code={first.code}
        >
          <span className="runner-error-icon" aria-hidden="true" />
          <div className="runner-issue-toast-body">
            <div className="runner-issue-toast-title">
              <strong>{summary.title}</strong>
              {visibleIssues.length > 1 ? (
                <span className="runner-issue-toast-count">
                  +{visibleIssues.length - 1}
                </span>
              ) : null}
            </div>
            {summary.message ? (
              <p className="runner-issue-toast-message">{summary.message}</p>
            ) : null}
            {hasDetails ? (
              <button
                type="button"
                className="runner-issue-toast-action"
                aria-haspopup="dialog"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen(true)}
              >
                {visibleIssues.length > 1
                  ? `View all ${visibleIssues.length} issues`
                  : 'View details'}
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="runner-issue-toast-close"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => setDismissed(true)}
          >
            <span className="runner-issue-drawer-close" aria-hidden="true" />
          </button>
        </article>
        {drawer}
      </section>
    );
  }

  return (
    <section
      ref={containerRef}
      className="runner-error-cards"
      aria-label={label}
    >
      {!compact && renderCard(first)}
      {compact || visibleIssues.length > 1 ? (
        <>
          <button
            type="button"
            className={
              compact
                ? `runner-error-card runner-error-summary is-${first.severity}`
                : 'runner-error-more'
            }
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            {summary && (
              <>
                <span className="runner-error-icon" aria-hidden="true" />
                <span className="runner-error-preview">
                  <strong>{summary.title}</strong>{' '}
                  {summary.message?.split(/\s*Diagnostics:\s*\{/, 1)[0]}
                </span>
              </>
            )}
            <span>
              {visibleIssues.length > 1
                ? `View all ${visibleIssues.length} issues`
                : 'View details'}
            </span>
          </button>
          {drawer}
        </>
      ) : null}
    </section>
  );
}
