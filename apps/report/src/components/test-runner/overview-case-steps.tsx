import { Tooltip } from 'antd';
import { useMemo } from 'react';
import { getCaseWorkspaceStepGroups } from './case-workspace-model';
import {
  type RunnerCaseView,
  type RunnerVisualFrame,
  type RunnerVisualIndex,
  getStepForVisualFrame,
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

const sampleFrames = (
  frames: readonly RunnerVisualFrame[],
  limit: number,
): RunnerVisualFrame[] => {
  if (frames.length <= limit) return [...frames];
  if (limit <= 1) return [frames.at(-1)!];
  const indices = new Set<number>();
  for (let index = 0; index < limit; index += 1) {
    indices.add(Math.round((index * (frames.length - 1)) / (limit - 1)));
  }
  return [...indices].map((index) => frames[index]);
};

export function getCaseVisualFrames(
  item: RunnerCaseView,
  visualIndex?: RunnerVisualIndex,
): RunnerVisualFrame[] {
  if (!visualIndex) return [];
  const steps = finalSteps(item);
  const details = steps.flatMap((step) => step.agentDetails ?? []);
  if (!details.length) return [];
  return getVisualFrames(details, visualIndex, Number.POSITIVE_INFINITY);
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
  frames: readonly RunnerVisualFrame[];
  onOpen(item: RunnerCaseView, stepId?: string): void;
}): JSX.Element | null {
  const steps = useMemo(() => finalSteps(item), [item]);
  if (!frames.length) return null;

  const sampled = sampleFrames(frames, MAX_INLINE_THUMBNAILS);
  const remainingCount = frames.length - sampled.length;
  const isFailed = item.status === 'failed';
  const openFrame = (frame: RunnerVisualFrame) => {
    const step = getStepForVisualFrame(steps, frame);
    onOpen(item, step?.id);
  };

  return (
    <div
      className="runner-overview-filmstrip"
      aria-label={`${frames.length} screenshots`}
    >
      {sampled.map((frame, index) => {
        const isLastFailed = isFailed && index === sampled.length - 1;
        return (
          <Tooltip
            key={frame.key}
            placement="top"
            mouseEnterDelay={0}
            mouseLeaveDelay={0}
            overlayClassName="runner-overview-thumb-tooltip"
            title={
              <div className="runner-overview-thumb-popover">
                <img src={frame.screenshot.base64} alt={frame.label} />
                <span>
                  {index + 1}/{frames.length} · {frame.label}
                </span>
              </div>
            }
          >
            <button
              type="button"
              className={`runner-overview-thumb${isLastFailed ? ' is-failed' : ''}`}
              aria-label={`Open screenshot ${index + 1}: ${frame.label}`}
              onClick={() => openFrame(frame)}
            >
              <img
                src={frame.screenshot.base64}
                alt={frame.label}
                loading="lazy"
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
          onClick={() => openFrame(frames.at(-1)!)}
        >
          +{remainingCount}
        </button>
      ) : null}
    </div>
  );
}
