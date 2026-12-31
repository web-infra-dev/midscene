import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
} from '@ant-design/icons';
import type { TestRunReportStep, TestRunReportValue } from '@midscene/core';
import type { ReactNode } from 'react';
import type { RunnerCaseStatus } from './model';
import { StatusBadge } from './status-badge';
import { StudioIcon } from './studio-primitives';

export type RunnerCaseDisplayMode = 'compact' | 'detailed';

export const formatDuration = (durationMs: number | undefined): string => {
  if (durationMs === undefined) return '—';
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(2)}s`;
  return `${Math.floor(durationMs / 60_000)}m${Math.round(
    (durationMs % 60_000) / 1_000,
  )}s`;
};

export const formatTimestamp = (value: string): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .formatToParts(new Date(value))
    .reduce<Record<string, string>>((result, part) => {
      result[part.type] = part.value;
      return result;
    }, {});
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
};

const statusMeta: Record<
  RunnerCaseStatus,
  {
    label: string;
    tone: 'success' | 'warning' | 'failed' | 'neutral';
    icon: ReactNode;
  }
> = {
  passed: {
    label: 'passed',
    tone: 'success',
    icon: <CheckCircleFilled />,
  },
  failed: {
    label: 'failed',
    tone: 'failed',
    icon: <CloseCircleFilled />,
  },
  'not-run': {
    label: 'not run',
    tone: 'neutral',
    icon: <ClockCircleOutlined />,
  },
};

export function caseStatusLabel(
  status: RunnerCaseStatus,
  recovered = false,
): string {
  return `${statusMeta[status].label}${status === 'passed' && recovered ? ' (earlier attempt failed)' : ''}`;
}

export function CaseStatus({
  status,
  quiet = false,
}: {
  status: RunnerCaseStatus;
  quiet?: boolean;
}): JSX.Element {
  const meta = statusMeta[status];
  return (
    <StatusBadge
      label={meta.label}
      tone={meta.tone}
      icon={meta.icon}
      quiet={quiet}
    />
  );
}

export function StepStatus({
  status,
  recovered = false,
  successLabel = 'Passed',
}: {
  recovered?: boolean;
  successLabel?: string;
  status: TestRunReportStep['status'];
}): JSX.Element {
  if (status === 'not-run')
    return (
      <ClockCircleOutlined
        className="runner-step-status is-not-run"
        aria-label="Not run"
      />
    );
  return status === 'success' ? (
    <span
      className={`runner-step-status ${recovered ? 'is-recovered' : 'is-success'}`}
      role="img"
      aria-label={recovered ? 'Passed after retry' : successLabel}
    >
      <StudioIcon name={recovered ? 'retry' : 'check'} />
    </span>
  ) : (
    <span
      className="runner-step-status is-failed"
      role="img"
      aria-label="Failed"
    >
      <StudioIcon name="close" />
    </span>
  );
}

export function ReportValue({
  value,
}: {
  value: TestRunReportValue | undefined;
}): JSX.Element | null {
  if (!value) return null;
  return (
    <div className="runner-json-block">
      <pre>{JSON.stringify(value.value, null, 2)}</pre>
      {value.redactedPaths?.length ? (
        <div className="runner-data-note">
          Redacted: {value.redactedPaths.join(', ')}
        </div>
      ) : null}
      {value.truncatedPaths?.length ? (
        <div className="runner-data-note">
          Truncated: {value.truncatedPaths.join(', ')}
        </div>
      ) : null}
    </div>
  );
}
