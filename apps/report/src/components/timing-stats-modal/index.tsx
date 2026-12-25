import './index.less';
import {
  BarChartOutlined,
  ClockCircleOutlined,
  QuestionCircleOutlined,
} from '@ant-design/icons';
import type { ExecutionTask, GroupedActionDump } from '@midscene/core';
import { Modal, Tooltip } from 'antd';
import { useMemo, useState } from 'react';
import {
  type TimingCategoryKey,
  type TimingCategoryRow,
  buildNiceTimelineTicks,
  collectReportTimingBreakdown,
} from '../../utils/timing-stats';

interface TimingStatsModalProps {
  open: boolean;
  onClose: () => void;
  dump: GroupedActionDump | null | undefined;
  onSelectTask?: (task: ExecutionTask) => void;
}

const CATEGORY_DESCRIPTION: Record<TimingCategoryKey, string> = {
  screenshot:
    'Page/device screenshot & UI context capture before and after tasks (separated from Model and Action steps).',
  model:
    'Pure LLM inference time across Plan, Locate, Assert, Query, and other AI calls.',
  action:
    'UI interactions (tap, input, etc.) plus pre-action preparation and post-action page settling waits.',
  other:
    'External idle gaps between top-level steps (e.g. user sleep or caller logic) plus tiny framework overhead.',
};

const METHODOLOGY_TOOLTIP =
  'Elapsed wall time is split into 4 mutually exclusive categories summing to 100%: Screenshot & UI Context (separated from steps), Model Calls, Action & Wait, and Idle & Other.';

function splitExecutionTitle(rawName: string): {
  kind?: string;
  title: string;
} {
  const sepIndex = rawName.indexOf(' - ');
  if (sepIndex > 0 && sepIndex <= 20) {
    return {
      kind: rawName.slice(0, sepIndex).trim(),
      title: rawName.slice(sepIndex + 3).trim(),
    };
  }
  return { title: rawName };
}

function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = ((ms % 60_000) / 1000).toFixed(1);
  return `${minutes}m ${seconds}s`;
}

function renderDuration(ms: number | undefined): JSX.Element | string {
  if (ms === undefined || !Number.isFinite(ms)) return '-';
  if (ms < 1000) {
    return (
      <span className="ts-dur">
        {Math.round(ms)}
        <span className="ts-unit">ms</span>
      </span>
    );
  }
  if (ms < 60_000) {
    return (
      <span className="ts-dur">
        {(ms / 1000).toFixed(2)}
        <span className="ts-unit">s</span>
      </span>
    );
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = ((ms % 60_000) / 1000).toFixed(1);
  return (
    <span className="ts-dur">
      {minutes}
      <span className="ts-unit">m</span> {seconds}
      <span className="ts-unit">s</span>
    </span>
  );
}

function formatPercent(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0.0%';
  const pct = share * 100;
  if (pct < 0.1) return '<0.1%';
  return `${pct.toFixed(1)}%`;
}

export const TimingStatsModal = ({
  open,
  onClose,
  dump,
  onSelectTask,
}: TimingStatsModalProps): JSX.Element => {
  const [hoveredCategory, setHoveredCategory] =
    useState<TimingCategoryKey | null>(null);

  const breakdown = useMemo(
    () => (open ? collectReportTimingBreakdown(dump) : null),
    [open, dump],
  );

  const handleJumpToTask = (task?: ExecutionTask) => {
    if (!task || !onSelectTask) return;
    onSelectTask(task);
    onClose();
  };

  const renderMetricCell = (ms: number, count: number) =>
    count > 0 ? renderDuration(ms) : '-';

  const renderCategoryRow = (
    row: TimingCategoryRow,
    isChild = false,
    childIndex = 0,
  ) => {
    const sharePct = Math.min(100, Math.max(0, row.share * 100));

    return (
      <tr
        key={row.key}
        className={`ts-table-row ${isChild ? 'is-child' : 'is-parent'} ${
          isChild && childIndex % 2 === 1 ? 'is-zebra' : ''
        }`}
      >
        <td className="ts-col-name">
          <div className="ts-name-cell">
            {!isChild ? (
              <span className={`ts-color-dot ts-cat-${row.category}`} />
            ) : (
              <span className={`ts-child-guide ts-cat-${row.category}`} />
            )}
            <span className="ts-row-label">{row.label}</span>
            {!isChild && (
              <Tooltip title={CATEGORY_DESCRIPTION[row.category]}>
                <QuestionCircleOutlined className="ts-help-icon" />
              </Tooltip>
            )}
          </div>
        </td>
        <td className="ts-col-total">
          <div className="ts-total-cell">
            <div className="ts-total-top">
              <span className="ts-total-val">
                {renderDuration(row.totalMs)}
              </span>
              <span className="ts-share-val">{formatPercent(row.share)}</span>
            </div>
            <div className="ts-mini-bar-track">
              {row.totalMs > 0 && (
                <div
                  className={`ts-mini-bar-fill ts-cat-${row.category}`}
                  style={{ width: `${sharePct}%` }}
                />
              )}
            </div>
          </div>
        </td>
        <td className="ts-col-num">{row.count > 0 ? row.count : '-'}</td>
        <td className="ts-col-num">{renderMetricCell(row.avgMs, row.count)}</td>
        <td className="ts-col-num">{renderMetricCell(row.p50Ms, row.count)}</td>
        <td className="ts-col-num">{renderMetricCell(row.p90Ms, row.count)}</td>
        <td className="ts-col-num">{renderMetricCell(row.p95Ms, row.count)}</td>
        <td className="ts-col-num">
          {row.count > 0 && row.slowestItem ? (
            row.slowestItem.task && onSelectTask ? (
              <Tooltip
                title={`Slowest: ${row.slowestItem.label} (${formatDuration(row.slowestItem.durationMs)}) — Click to jump`}
              >
                <button
                  type="button"
                  className="ts-jump-link"
                  onClick={() => handleJumpToTask(row.slowestItem?.task)}
                >
                  {renderDuration(row.maxMs)}
                </button>
              </Tooltip>
            ) : (
              renderDuration(row.maxMs)
            )
          ) : (
            '-'
          )}
        </td>
      </tr>
    );
  };

  const renderColGroup = () => (
    <colgroup>
      <col style={{ width: '27%' }} />
      <col style={{ width: '19%' }} />
      <col style={{ width: '7%' }} />
      <col style={{ width: '9.5%' }} />
      <col style={{ width: '9.5%' }} />
      <col style={{ width: '9.5%' }} />
      <col style={{ width: '9.5%' }} />
      <col style={{ width: '9%' }} />
    </colgroup>
  );

  const renderTableHeader = () => (
    <thead>
      <tr>
        <th className="ts-col-name">Category</th>
        <th className="ts-col-total">Total / Share</th>
        <th className="ts-col-num">Count</th>
        <th className="ts-col-num">Avg</th>
        <th className="ts-col-num">P50</th>
        <th className="ts-col-num">P90</th>
        <th className="ts-col-num">P95</th>
        <th className="ts-col-num">Max</th>
      </tr>
    </thead>
  );

  const timelineTicks = useMemo(
    () => buildNiceTimelineTicks(breakdown?.wallTimeMs ?? 0),
    [breakdown?.wallTimeMs],
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={940}
      centered
      destroyOnClose
      className="timing-stats-modal"
      title={
        <div className="ts-modal-title">
          <BarChartOutlined className="ts-modal-title-icon" />
          <span>Timing Statistics</span>
          {breakdown && breakdown.wallTimeMs > 0 && (
            <span className="ts-modal-subtitle">
              Total <strong>{formatDuration(breakdown.wallTimeMs)}</strong> ·{' '}
              {breakdown.executionCount} steps · {breakdown.taskCount} tasks
            </span>
          )}
        </div>
      }
    >
      {!breakdown || breakdown.wallTimeMs <= 0 ? (
        <div className="ts-empty">
          <ClockCircleOutlined className="ts-empty-icon" />
          <div>No timing data available for this report.</div>
        </div>
      ) : (
        <div className="ts-body">
          {/* 1. Global Timeline + Time Distribution */}
          <div className="ts-visual-section">
            {/* Global Timeline on top */}
            <div className="ts-timeline-block">
              <div className="ts-timeline-header">
                <span className="ts-section-title">Global Timeline</span>
                <span className="ts-section-hint">
                  True time scale · click any segment to jump to that step
                </span>
              </div>
              <div className="ts-timeline-track">
                {breakdown.wallTimeStart !== undefined &&
                  breakdown.segments.map((seg) => {
                    const leftPct =
                      ((seg.start - breakdown.wallTimeStart!) /
                        breakdown.wallTimeMs) *
                      100;
                    const rawWidthPct =
                      (seg.durationMs / breakdown.wallTimeMs) * 100;
                    const widthPct = Math.max(rawWidthPct, 0.25);
                    const offsetStart = seg.start - breakdown.wallTimeStart!;
                    const offsetEnd = seg.end - breakdown.wallTimeStart!;
                    const isDimmed =
                      hoveredCategory !== null &&
                      hoveredCategory !== seg.category;

                    const parsedExec = seg.executionName
                      ? splitExecutionTitle(seg.executionName)
                      : null;

                    const tooltipContent = (
                      <div className="ts-seg-tooltip">
                        <div className="ts-seg-tooltip-header">
                          <span className="ts-seg-tooltip-label">
                            <span
                              className={`ts-color-dot ts-cat-${seg.category}`}
                            />
                            {seg.label}
                          </span>
                          <span className="ts-seg-tooltip-dur">
                            {formatDuration(seg.durationMs)}
                          </span>
                        </div>
                        <div className="ts-seg-tooltip-range">
                          <span className="ts-seg-tooltip-range-key">Time</span>
                          <span className="ts-seg-tooltip-range-val">
                            {formatDuration(offsetStart)} –{' '}
                            {formatDuration(offsetEnd)}
                          </span>
                        </div>
                        {seg.gapDetail ? (
                          <div className="ts-seg-tooltip-section ts-seg-tooltip-gap">
                            <div className="ts-seg-tooltip-gap-row">
                              <span className="ts-seg-tooltip-tag">
                                After #{seg.gapDetail.fromExecutionIndex + 1}
                              </span>
                              <span className="ts-seg-tooltip-gap-text">
                                {
                                  splitExecutionTitle(
                                    seg.gapDetail.fromExecutionName,
                                  ).title
                                }
                              </span>
                            </div>
                            <div className="ts-seg-tooltip-gap-row">
                              <span className="ts-seg-tooltip-tag">
                                Before #{seg.gapDetail.toExecutionIndex + 1}
                              </span>
                              <span className="ts-seg-tooltip-gap-text">
                                {
                                  splitExecutionTitle(
                                    seg.gapDetail.toExecutionName,
                                  ).title
                                }
                              </span>
                            </div>
                          </div>
                        ) : (
                          parsedExec && (
                            <div className="ts-seg-tooltip-section">
                              <div className="ts-seg-tooltip-step-meta">
                                {seg.executionIndex !== undefined && (
                                  <span className="ts-seg-tooltip-tag">
                                    Step #{seg.executionIndex + 1}
                                  </span>
                                )}
                                {parsedExec.kind && (
                                  <span className="ts-seg-tooltip-tag is-kind">
                                    {parsedExec.kind}
                                  </span>
                                )}
                              </div>
                              <div className="ts-seg-tooltip-desc">
                                {parsedExec.title}
                              </div>
                            </div>
                          )
                        )}
                        {seg.task && onSelectTask && (
                          <div className="ts-seg-tooltip-hint">
                            Click bar to inspect step
                          </div>
                        )}
                      </div>
                    );

                    return (
                      <Tooltip key={seg.id} title={tooltipContent}>
                        <button
                          type="button"
                          className={`ts-timeline-seg ts-cat-${seg.category} ${
                            isDimmed ? 'is-dimmed' : ''
                          }`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                          }}
                          aria-label={`${seg.label} ${formatDuration(seg.durationMs)}`}
                          onClick={() => handleJumpToTask(seg.task)}
                        />
                      </Tooltip>
                    );
                  })}
              </div>
              <div className="ts-timeline-axis">
                {timelineTicks.map((tick) => (
                  <span
                    key={tick.ms}
                    className={`ts-axis-tick ${
                      tick.ms === 0
                        ? 'is-start'
                        : tick.isEnd
                          ? 'is-end'
                          : 'is-mid'
                    }`}
                    style={{ left: `${tick.leftPct}%` }}
                  >
                    <span className="ts-axis-mark" />
                    <span className="ts-axis-label">{tick.label}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="ts-visual-divider" />

            {/* Time Distribution: Fixed order Screenshot -> Model -> Action -> Idle & Other */}
            <div className="ts-distribution-block">
              <div className="ts-section-header">
                <span className="ts-section-title-group">
                  <span className="ts-section-title">Time Distribution</span>
                  <Tooltip
                    title={
                      breakdown.hasOverlap
                        ? `${METHODOLOGY_TOOLTIP} Concurrent calls detected: shares are normalized by cumulative duration (${formatDuration(breakdown.cumulativeTotalMs)}).`
                        : METHODOLOGY_TOOLTIP
                    }
                  >
                    <QuestionCircleOutlined className="ts-help-icon" />
                  </Tooltip>
                </span>
                <span className="ts-section-hint">
                  {breakdown.hasOverlap
                    ? `Concurrent calls · cumulative ${formatDuration(breakdown.cumulativeTotalMs)}`
                    : 'Hover a category to highlight on timeline'}
                </span>
              </div>

              <div className="ts-stacked-bar">
                {breakdown.categories.map((cat) => {
                  if (cat.totalMs <= 0) return null;
                  const widthPct = cat.share * 100;
                  return (
                    <Tooltip
                      key={cat.key}
                      title={`${cat.label}: ${formatDuration(cat.totalMs)} (${formatPercent(cat.share)})`}
                    >
                      <div
                        className={`ts-stacked-segment ts-cat-${cat.category} ${
                          hoveredCategory && hoveredCategory !== cat.category
                            ? 'is-dimmed'
                            : ''
                        }`}
                        style={{ width: `${widthPct}%` }}
                        onMouseEnter={() => setHoveredCategory(cat.category)}
                        onMouseLeave={() => setHoveredCategory(null)}
                      />
                    </Tooltip>
                  );
                })}
              </div>

              {/* Legend with timing info right below */}
              <div className="ts-legend-grid">
                {breakdown.categories.map((cat) => {
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      className={`ts-legend-item ${
                        hoveredCategory === cat.category ? 'is-active' : ''
                      } ${
                        hoveredCategory && hoveredCategory !== cat.category
                          ? 'is-dimmed'
                          : ''
                      }`}
                      onMouseEnter={() => setHoveredCategory(cat.category)}
                      onMouseLeave={() => setHoveredCategory(null)}
                    >
                      <div className="ts-legend-top">
                        <span
                          className={`ts-color-dot ts-cat-${cat.category}`}
                        />
                        <span className="ts-legend-label">{cat.label}</span>
                        <Tooltip title={CATEGORY_DESCRIPTION[cat.category]}>
                          <QuestionCircleOutlined className="ts-help-icon" />
                        </Tooltip>
                      </div>
                      <div className="ts-legend-metrics">
                        <span className="ts-legend-dur">
                          {renderDuration(cat.totalMs)}
                        </span>
                        <span className="ts-legend-pct">
                          {formatPercent(cat.share)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 2. Category Breakdown Cards */}
          <div className="ts-breakdown-section">
            <div className="ts-cards-list">
              <div className="ts-cards-sticky-header">
                <table className="ts-table ts-cards-header-table">
                  {renderColGroup()}
                  {renderTableHeader()}
                </table>
              </div>
              {breakdown.categories.map((cat) => (
                <div
                  key={cat.key}
                  className={`ts-cat-card ts-card-accent-${cat.category}`}
                >
                  <table className="ts-table">
                    {renderColGroup()}
                    <tbody>
                      {renderCategoryRow(cat, false)}
                      {cat.children?.map((child, idx) =>
                        renderCategoryRow(child, true, idx),
                      )}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default TimingStatsModal;
