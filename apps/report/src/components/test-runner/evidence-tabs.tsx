import type {
  TestRunReportOperationEvent,
  TestRunReportPlannedStep,
  TestRunReportStep,
} from '@midscene/core';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { CaptureTime } from './capture-time';
import { ErrorCards } from './error-card';
import { IssueInformation } from './issue-information';
import type { ReportIssue } from './issues';
import { getStepDisplayName } from './model';
import { DisclosureChevron } from './studio-primitives';
import { ReportValue, formatDuration } from './view-primitives';

export type RunnerInspectorTab = 'record' | 'io';

const operationCopy: Record<
  TestRunReportOperationEvent['operationKind'],
  { label: string; description: string }
> = {
  node: {
    label: 'Run step',
    description: 'Runs the entire step, including any Agent operations.',
  },
  acquisition: {
    label: 'Get Agent',
    description:
      'Gets the Agent used by this step. An existing Agent may be reused.',
  },
  resource: {
    label: 'Run Agent operation',
    description:
      'Runs an operation through the Agent, such as clicking, checking a condition, or recording a screenshot.',
  },
  readiness: {
    label: 'Wait for app readiness',
    description: 'Waits for the configured readiness callback after an action.',
  },
  cleanup: {
    label: 'Clean up resources',
    description: 'Runs cleanup for resources used during execution.',
  },
};

const eventCopy: Record<
  TestRunReportOperationEvent['kind'],
  { label: string; description: string }
> = {
  started: { label: 'Started', description: 'The operation has started.' },
  settled: {
    label: 'Finished',
    description: 'The operation has ended.',
  },
  'runner-returned': {
    label: 'Result returned',
    description:
      'The Runner has returned the step result. The underlying operation may still be running.',
  },
  'cancel-requested': {
    label: 'Cancellation requested',
    description:
      'Cancellation was requested. The operation may still be running.',
  },
  'cleanup-deferred': {
    label: 'Cleanup postponed',
    description:
      'Cleanup was postponed while unfinished operations still use the resources.',
  },
};

const isAbnormalEvent = (event: TestRunReportOperationEvent): boolean =>
  Boolean(
    event.pending ||
      event.kind === 'cancel-requested' ||
      event.kind === 'cleanup-deferred',
  );

function getStepEvents(step: TestRunReportStep): TestRunReportOperationEvent[] {
  if (step.status === 'not-run') return [];
  if (step.operations) return step.operations.events;
  return [
    {
      operationId: step.id,
      operationKind: 'node',
      kind: 'started',
      at: step.startedAt,
    },
    {
      operationId: step.id,
      operationKind: 'node',
      kind: 'settled',
      at: step.endedAt,
      status: step.status,
    },
  ];
}

function RuntimeEvents({
  step,
  events,
  showCaptureTime,
}: {
  step: TestRunReportStep;
  events: readonly TestRunReportOperationEvent[];
  showCaptureTime: boolean;
}): JSX.Element {
  if (!events.length) {
    return (
      <div className="runner-events-empty">
        <p>No operation events were recorded.</p>
        {showCaptureTime && step.operations?.capturedAt ? (
          <span className="runner-events-capture">
            Captured at <CaptureTime value={step.operations.capturedAt} />
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <section className="runner-event-list" aria-label="Operation events">
      {events.map((event, index) => {
        const failed = event.status === 'failed';
        const pending = Boolean(event.pending);
        const warning =
          !failed &&
          (pending ||
            event.kind === 'cancel-requested' ||
            event.kind === 'cleanup-deferred');
        return (
          <div
            className={`runner-event-row${failed ? ' is-failed' : warning ? ' is-warning' : ''}`}
            key={`${event.operationId}:${index}`}
          >
            <i />
            <time dateTime={event.at} title={event.at}>
              +
              {Math.max(
                0,
                Date.parse(event.at) - Date.parse(step.startedAt ?? event.at),
              )}
              ms
            </time>
            <div className="runner-event-main">
              <span
                className="runner-event-label"
                title={`Operation ID: ${event.operationId}`}
              >
                <span
                  title={`${event.operationKind}: ${operationCopy[event.operationKind].description}`}
                >
                  {operationCopy[event.operationKind].label}
                </span>
                {' · '}
                <span
                  title={`${event.kind}: ${eventCopy[event.kind].description}`}
                >
                  {eventCopy[event.kind].label}
                </span>
              </span>
              {failed ? (
                <span className="runner-event-tag is-failed">Failed</span>
              ) : null}
              {pending ? (
                <span className="runner-event-tag is-warning">
                  Still running
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
      {showCaptureTime && step.operations?.capturedAt ? (
        <footer>
          <span>
            Captured at <CaptureTime value={step.operations.capturedAt} />
          </span>
        </footer>
      ) : null}
    </section>
  );
}

function StepDetails({
  step,
  attemptStartedAt,
  plannedStep,
  issues,
  navigableStepIds,
  includeErrors,
}: {
  step: TestRunReportStep;
  attemptStartedAt?: string;
  plannedStep?: TestRunReportPlannedStep;
  issues: readonly ReportIssue[];
  navigableStepIds?: ReadonlySet<string>;
  includeErrors: boolean;
}): JSX.Element {
  const [inputMode, setInputMode] = useState<'resolved' | 'template'>(
    'resolved',
  );
  useEffect(() => {
    setInputMode('resolved');
  }, [step.id]);

  const hasTemplateDiff = Boolean(
    step.input &&
      plannedStep?.input &&
      JSON.stringify(plannedStep.input) !== JSON.stringify(step.input),
  );
  const displayedInput =
    hasTemplateDiff && inputMode === 'template'
      ? plannedStep?.input
      : (step.input ?? plannedStep?.input);
  const hasInput = displayedInput !== undefined;

  const hasOutputData = step.output?.data !== undefined;
  const distinctOutputSummary =
    step.output?.summary && step.output.summary !== getStepDisplayName(step)
      ? step.output.summary
      : undefined;
  const hasOutput = hasOutputData || Boolean(distinctOutputSummary);

  const hasVisibleErrors =
    includeErrors && issues.some((issue) => issue.severity !== 'info');
  const hasNotRunIssue = issues.some((issue) => issue.code === 'NOT_RUN');

  const events = getStepEvents(step);
  const hasAbnormal = events.some(isAbnormalEvent);
  const showCaptureTime =
    hasAbnormal || (step.status !== 'not-run' && events.length === 0);
  const showEventsSection =
    events.length > 0 ||
    (step.status !== 'not-run' && Boolean(step.operations));

  const startOffsetMs =
    attemptStartedAt && step.startedAt
      ? Date.parse(step.startedAt) - Date.parse(attemptStartedAt)
      : undefined;
  const metaItems: Array<{ label: string; value: string }> = [
    { label: 'Phase', value: step.phase },
    ...(plannedStep?.timeoutMs !== undefined
      ? [{ label: 'Timeout', value: formatDuration(plannedStep.timeoutMs) }]
      : []),
    ...(plannedStep?.continueOnError || step.continuedAfterError
      ? [{ label: 'Continue on error', value: 'Yes' }]
      : []),
    ...(step.waitForPreviousOperationMs
      ? [
          {
            label: 'Waited',
            value: formatDuration(step.waitForPreviousOperationMs),
          },
        ]
      : []),
    ...(startOffsetMs !== undefined && Number.isFinite(startOffsetMs)
      ? [
          {
            label: 'Started',
            value: `${startOffsetMs < 0 ? '-' : startOffsetMs > 0 ? '+' : ''}${formatDuration(Math.abs(startOffsetMs))}`,
          },
        ]
      : []),
  ];

  return (
    <div className="runner-step-details">
      <div className="runner-step-summary">
        <dl className="runner-step-meta-strip">
          {metaItems.map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd>{item.value}</dd>
            </div>
          ))}
        </dl>
        {!hasVisibleErrors &&
        !hasNotRunIssue &&
        !hasInput &&
        !hasOutput &&
        !step.output?.summary?.trim() ? (
          <p className="runner-step-empty">
            No input or output recorded for this step.
          </p>
        ) : null}
      </div>

      {includeErrors ? (
        <ErrorCards
          issues={issues}
          label="Node issues"
          navigableStepIds={navigableStepIds}
          currentStepId={step.id}
        />
      ) : null}

      <IssueInformation
        issues={issues}
        navigableStepIds={navigableStepIds}
        currentStepId={step.id}
      />

      {hasInput ? (
        <section className="runner-studio-card">
          <div className="runner-studio-card-head">
            <h4>{step.input ? 'Input' : 'Planned input'}</h4>
            {hasTemplateDiff ? (
              <div className="runner-input-mode-switch">
                <button
                  type="button"
                  aria-pressed={inputMode === 'resolved'}
                  onClick={() => setInputMode('resolved')}
                >
                  Resolved
                </button>
                <button
                  type="button"
                  aria-pressed={inputMode === 'template'}
                  onClick={() => setInputMode('template')}
                >
                  Template
                </button>
              </div>
            ) : null}
          </div>
          <div className="runner-studio-card-body">
            <ReportValue value={displayedInput} />
          </div>
        </section>
      ) : null}

      {hasOutput ? (
        <section className="runner-studio-card">
          <div className="runner-studio-card-head">
            <h4>Output</h4>
          </div>
          <div className="runner-studio-card-body">
            {distinctOutputSummary ? (
              <p className="runner-step-prose">{distinctOutputSummary}</p>
            ) : null}
            {hasOutputData ? <ReportValue value={step.output?.data} /> : null}
          </div>
        </section>
      ) : null}

      {showEventsSection ? (
        <details
          className="runner-studio-card runner-events-disclosure"
          open={hasAbnormal ? true : undefined}
        >
          <summary>
            <DisclosureChevron />
            <span>Execution events</span>
            <small>{events.length}</small>
          </summary>
          <RuntimeEvents
            step={step}
            events={events}
            showCaptureTime={showCaptureTime}
          />
        </details>
      ) : null}
    </div>
  );
}

export function EvidenceTabs({
  step,
  attemptStartedAt,
  plannedStep,
  issues = [],
  navigableStepIds,
  tab,
  onChange,
  recordContent,
  stabilizeContentHeight = false,
}: {
  step: TestRunReportStep;
  attemptNumber?: number;
  attemptCount?: number;
  attemptStartedAt?: string;
  plannedStep?: TestRunReportPlannedStep;
  issues?: readonly ReportIssue[];
  navigableStepIds?: ReadonlySet<string>;
  context?: Record<string, string>;
  tab: RunnerInspectorTab;
  onChange(tab: RunnerInspectorTab): void;
  recordContent?: ReactNode;
  stabilizeContentHeight?: boolean;
}): JSX.Element {
  const hasRecord = recordContent !== undefined && recordContent !== null;
  const activeTab = tab === 'record' && !hasRecord ? 'io' : tab;
  const tabs = [
    ...(hasRecord ? ([['record', 'Record']] as const) : []),
    ['io', 'Details'],
  ] as const;
  useEffect(() => {
    if (activeTab !== tab) onChange(activeTab);
  }, [activeTab, onChange, tab]);

  if (!hasRecord) {
    return (
      <StepDetails
        step={step}
        attemptStartedAt={attemptStartedAt}
        plannedStep={plannedStep}
        issues={issues}
        navigableStepIds={navigableStepIds}
        includeErrors
      />
    );
  }

  return (
    <>
      <div className="runner-detail-inspector-tabs" role="tablist">
        {tabs.map(([value, label]) => (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === value}
            className={activeTab === value ? 'is-selected' : ''}
            key={value}
            onClick={() => onChange(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className={`runner-detail-inspector-content${stabilizeContentHeight ? ' has-stable-trace-height' : ''}`}
      >
        {activeTab === 'record' ? recordContent : null}
        {activeTab === 'io' ? (
          <StepDetails
            step={step}
            attemptStartedAt={attemptStartedAt}
            plannedStep={plannedStep}
            issues={issues}
            navigableStepIds={navigableStepIds}
            includeErrors={false}
          />
        ) : null}
      </div>
    </>
  );
}
