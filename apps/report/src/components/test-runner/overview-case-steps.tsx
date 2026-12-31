import { DeferredImage } from '@midscene/visualizer';
import { Button, Modal, Tooltip } from 'antd';
import { useMemo, useState } from 'react';
import { getCaseWorkspaceStepGroups } from './case-workspace-model';
import {
  type RunnerCaseView,
  type RunnerVisualIndex,
  evenlySample,
  getVisualFrames,
} from './model';
import { formatDuration } from './view-primitives';

const MAX_INLINE_THUMBNAILS = 5;
const STEP_DURATION_EXPONENT = 0.85;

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
      (sum, step) => sum + (step.durationMs ?? 0) ** STEP_DURATION_EXPONENT,
      0,
    );
    largest = Math.max(
      largest,
      variable / Math.max(200 - steps.length * 5, 40),
    );
  }
  return largest ? 1 / largest : 1;
}

// Keep the owning step and the original position even after sampling.
export function getCaseVisualFrames(
  item: RunnerCaseView,
  visualIndex: RunnerVisualIndex,
) {
  return finalSteps(item).flatMap((step) =>
    getVisualFrames(
      step.agentDetails,
      visualIndex,
      Number.POSITIVE_INFINITY,
    ).map((frame) => ({ frame, step })),
  );
}

type CaseFrames = ReturnType<typeof getCaseVisualFrames>;

export function getThumbnailIndices(frames: CaseFrames) {
  const indices = frames.map((_, index) => index);
  const failures = indices.filter((index) => {
    const { step } = frames[index];
    return step.status === 'failed' && step !== frames[index + 1]?.step;
  });
  if (failures.length >= MAX_INLINE_THUMBNAILS) {
    return evenlySample(failures, MAX_INLINE_THUMBNAILS);
  }
  const selected = new Set(failures);
  const others = indices.filter((index) => !selected.has(index));
  return [
    ...failures,
    ...evenlySample(others, MAX_INLINE_THUMBNAILS - failures.length),
  ].sort((a, b) => a - b);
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
  const steps = useMemo(() => finalSteps(item), [item]);

  return (
    <div className="runner-overview-case-steps">
      <span className="runner-step-bars" aria-label={`${steps.length} steps`}>
        {steps.map((step, index) => (
          <button
            type="button"
            key={step.id}
            className={`is-${step.status}${step.phase === 'steps' ? '' : ' is-hook'}`}
            style={{
              width: `${(3 + scale * (step.durationMs ?? 0) ** STEP_DURATION_EXPONENT).toFixed(1)}px`,
            }}
            title={`#${index + 1} ${step.node} · ${formatDuration(step.status === 'not-run' ? undefined : step.durationMs)}`}
            aria-label={`Open step ${index + 1}: ${step.node}`}
            onClick={() => onOpen(item, step.id)}
          />
        ))}
      </span>
      <span className="runner-overview-case-meta-text">
        {steps.length} {steps.length === 1 ? 'step' : 'steps'}
        {item.testCase.attempts.length > 1
          ? ` · ${item.testCase.attempts.length} attempts`
          : ''}
      </span>
    </div>
  );
}

export function OverviewCaseFilmstrip({
  item,
  frames,
  onOpen,
}: {
  item: RunnerCaseView;
  frames: CaseFrames;
  onOpen(item: RunnerCaseView, stepId?: string): void;
}): JSX.Element | null {
  const [selected, setSelected] = useState<number>();
  if (!frames.length) return null;
  const sampled = getThumbnailIndices(frames);
  const remainingCount = frames.length - sampled.length;
  const current = selected === undefined ? undefined : frames[selected];

  return (
    <div
      className="runner-overview-filmstrip"
      aria-label={`${frames.length} screenshots`}
    >
      {sampled.map((index) => {
        const { frame, step } = frames[index];
        const failed = step.status === 'failed';
        return (
          <Tooltip
            key={`${step.id}:${frame.key}:${index}`}
            placement="top"
            mouseEnterDelay={0}
            mouseLeaveDelay={0}
            overlayClassName="runner-overview-thumb-tooltip"
            title={
              selected === undefined && (
                <div className="runner-overview-thumb-popover">
                  <DeferredImage
                    src={frame.screenshot.base64}
                    alt={frame.label}
                  />
                  <span>
                    {index + 1}/{frames.length} · {frame.label}
                    {failed ? ' (failed step)' : ''}
                  </span>
                </div>
              )
            }
          >
            <button
              type="button"
              className={`runner-overview-thumb${failed ? ' is-failed' : ''}`}
              aria-label={`Open screenshot ${index + 1}: ${frame.label}${failed ? ' (failed step)' : ''}`}
              onClick={() => setSelected(index)}
            >
              <DeferredImage
                src={frame.screenshot.base64}
                alt={frame.label}
                loading="lazy"
                lazyDecode
              />
            </button>
          </Tooltip>
        );
      })}
      {remainingCount > 0 ? (
        <button
          type="button"
          className="runner-overview-thumb-more"
          title={`View all ${frames.length} screenshots`}
          aria-label={`View all ${frames.length} screenshots in ${item.testCase.name}`}
          onClick={() => setSelected(0)}
        >
          +{remainingCount}
        </button>
      ) : null}
      {current && selected !== undefined ? (
        <Modal
          open
          centered
          width={900}
          title={`Screenshot ${selected + 1} of ${frames.length} · ${current.step.node}`}
          onCancel={() => setSelected(undefined)}
          footer={
            <>
              <Button
                disabled={frames.length === 1}
                onClick={() =>
                  setSelected((selected + frames.length - 1) % frames.length)
                }
              >
                Previous
              </Button>
              <Button
                disabled={frames.length === 1}
                onClick={() => setSelected((selected + 1) % frames.length)}
              >
                Next
              </Button>
              <Button
                type="primary"
                onClick={() => onOpen(item, current.step.id)}
              >
                Open step
              </Button>
            </>
          }
        >
          <DeferredImage
            className="runner-overview-screenshot"
            alt={current.frame.label}
            src={current.frame.screenshot.base64}
            keepPreviousOnLoad
          />
        </Modal>
      ) : null}
    </div>
  );
}
