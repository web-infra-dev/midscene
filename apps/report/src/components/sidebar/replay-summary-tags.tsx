import { Tag, Tooltip } from 'antd';
import type { getReplaySummary } from './replay-summary';

type ReplaySummary = NonNullable<ReturnType<typeof getReplaySummary>>;

export function ReplaySummaryTags({ summary }: { summary: ReplaySummary }) {
  const { strategy, hits, total, fallbackSteps } = summary;
  const count = fallbackSteps.length;
  const fallbackTitle = count
    ? `Switched to aiAct at ${fallbackSteps.map((id) => `Step ${id}`).join(', ')}`
    : 'No AI fallback';

  return (
    <>
      {strategy && (
        <Tag className="replay-tag" bordered={false}>
          {strategy === 'path-first' ? 'Path First' : 'Goal First'}
        </Tag>
      )}
      <Tooltip title="Matched steps out of all roadbook steps, regardless of action outcome">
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
