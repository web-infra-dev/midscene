import { CloseCircleFilled, SearchOutlined } from '@ant-design/icons';
import { Input } from 'antd';

export function CaseSearch({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange(value: string): void;
}): JSX.Element {
  return (
    <Input
      className="runner-overview-search"
      prefix={<SearchOutlined />}
      aria-label="Search projects, files, cases, and details"
      placeholder="Search projects, files, cases…"
      value={query}
      onChange={(event) => onQueryChange(event.target.value)}
      suffix={
        <button
          type="button"
          className={`runner-search-clear${query ? '' : ' is-hidden'}`}
          aria-label="Clear breakdown search"
          aria-hidden={!query}
          disabled={!query}
          onClick={() => onQueryChange('')}
        >
          <CloseCircleFilled />
        </button>
      }
    />
  );
}
