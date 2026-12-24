import type { TestRunReportAttempt } from '@midscene/core';
import { Popover } from 'antd';
import { useRef, useState } from 'react';
import type { RunnerCaseView } from './model';
import { StudioIcon } from './studio-primitives';
import { StepStatus, formatDuration } from './view-primitives';

export const maxInlineAttempts = 3;

interface AttemptOption {
  value: number;
  label: string;
  status: TestRunReportAttempt['status'];
  durationMs: number;
  selected: boolean;
  select(): void;
}

export function AttemptMenu({
  label,
  options,
  onSelect,
  onEscape,
}: {
  label: string;
  options: readonly AttemptOption[];
  onSelect(option: AttemptOption): void;
  onEscape?(): void;
}): JSX.Element {
  return (
    <dialog
      open
      className="runner-attempt-menu"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onEscape?.();
        }
      }}
    >
      {options.map((option) => (
        <button
          type="button"
          aria-current={option.selected ? 'true' : undefined}
          key={option.value}
          onClick={() => onSelect(option)}
        >
          <StepStatus status={option.status} />
          <span className="runner-attempt-option-label">{option.label}</span>
          <time>{formatDuration(option.durationMs)}</time>
        </button>
      ))}
    </dialog>
  );
}

export function AttemptSelect({
  item,
  selectedAttempt,
  selectedDocumentAttemptIndex,
  onSelectAttempt,
  onSelectDocumentAttempt,
  defaultOpen = false,
}: {
  item: RunnerCaseView;
  selectedAttempt?: TestRunReportAttempt;
  selectedDocumentAttemptIndex?: number;
  onSelectAttempt(attempt: TestRunReportAttempt): void;
  onSelectDocumentAttempt?(attemptIndex: number): void;
  defaultOpen?: boolean;
}): JSX.Element | null {
  const [open, setOpen] = useState(defaultOpen);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const documentAttempts = item.document.attempts;
  const isDocumentRetry = Boolean(
    documentAttempts && documentAttempts.length > 1,
  );
  const options: AttemptOption[] = isDocumentRetry
    ? documentAttempts!.map((attempt) => ({
        value: attempt.attemptIndex!,
        label: `File attempt ${attempt.attemptIndex! + 1}`,
        status: attempt.status,
        durationMs: attempt.durationMs ?? 0,
        selected: selectedDocumentAttemptIndex === attempt.attemptIndex,
        select: () => onSelectDocumentAttempt?.(attempt.attemptIndex!),
      }))
    : item.testCase.attempts.map((attempt) => ({
        value: attempt.attemptIndex,
        label: `Attempt ${attempt.attemptIndex + 1}`,
        status: attempt.status,
        durationMs: attempt.durationMs,
        selected: selectedAttempt?.attemptId === attempt.attemptId,
        select: () => onSelectAttempt(attempt),
      }));

  if (!options.length) return null;

  if (options.length > maxInlineAttempts) {
    const activeIndex = Math.max(
      0,
      options.findIndex((option) => option.selected),
    );
    const active = options[activeIndex];
    return (
      <div className="runner-attempt-picker">
        <Popover
          trigger="click"
          placement="bottomLeft"
          arrow={false}
          open={open}
          onOpenChange={setOpen}
          rootClassName="runner-attempt-popover"
          getPopupContainer={(trigger) =>
            trigger.closest<HTMLElement>('.test-runner-report') ?? document.body
          }
          destroyOnHidden
          content={
            <AttemptMenu
              label={isDocumentRetry ? 'File attempts' : 'Attempts'}
              options={options}
              onSelect={(option) => {
                setOpen(false);
                option.select();
              }}
              onEscape={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            />
          }
        >
          <button
            ref={triggerRef}
            type="button"
            className="runner-attempt-picker-trigger"
            aria-label="Select attempt"
            aria-haspopup="dialog"
            aria-expanded={open}
          >
            <StepStatus status={active.status} />
            <span className="runner-attempt-picker-label">{active.label}</span>
            <time>({formatDuration(active.durationMs)})</time>
            <span className="runner-attempt-picker-count">
              {activeIndex + 1}/{options.length}
            </span>
            <StudioIcon name="down" className="runner-attempt-picker-chevron" />
          </button>
        </Popover>
      </div>
    );
  }

  if (isDocumentRetry) {
    return (
      <div className="runner-attempt-tabs" aria-label="File attempts">
        {documentAttempts!.map((attempt) => (
          <button
            type="button"
            key={attempt.attemptIndex}
            aria-pressed={selectedDocumentAttemptIndex === attempt.attemptIndex}
            onClick={() => onSelectDocumentAttempt?.(attempt.attemptIndex!)}
          >
            <StepStatus status={attempt.status} /> File attempt{' '}
            {attempt.attemptIndex! + 1}{' '}
            <time>({formatDuration(attempt.durationMs ?? 0)})</time>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="runner-attempt-tabs" aria-label="Attempts">
      {item.testCase.attempts.map((attempt) => (
        <button
          type="button"
          key={attempt.attemptId}
          aria-pressed={selectedAttempt?.attemptId === attempt.attemptId}
          onClick={() => onSelectAttempt(attempt)}
        >
          <StepStatus status={attempt.status} /> Attempt{' '}
          {attempt.attemptIndex + 1}{' '}
          <time>({formatDuration(attempt.durationMs)})</time>
        </button>
      ))}
    </div>
  );
}
