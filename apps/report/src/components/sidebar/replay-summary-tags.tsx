import { Tag, Tooltip } from 'antd';
import type { getReplaySummary } from './replay-summary';

type ReplaySummary = NonNullable<ReturnType<typeof getReplaySummary>>;

const STRATEGY_LABELS: Record<string, string> = {
  'recover-step': 'Recover Step',
  'handoff-task': 'Handoff Task',
  none: 'No Fallback',
};

export function ReplaySummaryTags({ summary }: { summary: ReplaySummary }) {
  const { strategy, hits, total, fallbackSteps } = summary;
  const count = fallbackSteps.length;
  const strategyLabel = strategy ? STRATEGY_LABELS[strategy] : undefined;
  const fallbackTitle = count
    ? `Switched to aiAct at ${fallbackSteps.map((id) => `Step ${id}`).join(', ')}`
    : strategy === 'none'
      ? 'AI fallback disabled'
      : 'No AI fallback';

  return (
    <>
      {strategyLabel && (
        <Tag className="replay-tag" bordered={false}>
          {strategyLabel}
        </Tag>
      )}
      <Tooltip title="Matched steps out of all ReplayBook steps, regardless of action outcome">
        <Tag
          className="replay-tag"
          bordered={false}
          color={hits === total ? 'green' : 'orange'}
        >
          {hits}/{total} Hits
        </Tag>
      </Tooltip>
      <Tooltip title={fallbackTitle}>
        <Tag
          className="replay-tag"
          bordered={false}
          color={count ? 'orange' : undefined}
        >
          {count} {count === 1 ? 'Fallback' : 'Fallbacks'}
        </Tag>
      </Tooltip>
    </>
  );
}
