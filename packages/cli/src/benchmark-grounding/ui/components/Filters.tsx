import { useMemo, useState } from 'react';
import {
  type Filters as FilterValues,
  type TestcaseView,
  resultStatusLabels,
} from '../types';
import { FilterSelect } from './FilterSelect';

function uniqueOptions(
  values: string[],
  first: string,
  label = (value: string) => value,
) {
  return [
    { value: '', text: first },
    ...[...new Set(values)]
      .sort()
      .map((value) => ({ value, text: label(value) })),
  ];
}

export function Filters({
  testcases,
  filters,
  showResults,
  onChange,
  onClear,
}: {
  testcases: TestcaseView[];
  filters: FilterValues;
  showResults: boolean;
  onChange: (filters: FilterValues) => void;
  onClear: () => void;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const groups = useMemo(
    () => [
      {
        key: 'platform' as const,
        label: 'Platform',
        options: uniqueOptions(
          testcases.map((item) => item.platform),
          'All platforms',
          (value) => (value === 'web' ? 'Web' : 'Mobile'),
        ),
      },
      {
        key: 'category' as const,
        label: 'Category',
        options: uniqueOptions(
          testcases.map((item) => item.category.item),
          'All categories',
        ),
      },
      {
        key: 'dataset' as const,
        label: 'Source',
        options: uniqueOptions(
          testcases.map((item) => item.reference.dataset).filter(Boolean),
          'All sources',
        ),
      },
      {
        key: 'outcome' as const,
        label: 'Expected Outcome',
        options: [
          { value: '', text: 'All outcomes' },
          { value: 'point', text: 'Target' },
          { value: 'refusal', text: 'Refusal' },
        ],
      },
      {
        key: 'result' as const,
        label: 'Model Result',
        options: [
          { value: '', text: 'All results' },
          { value: 'passed', text: resultStatusLabels.passed },
          { value: 'failed', text: resultStatusLabels.failed },
          { value: 'error', text: resultStatusLabels.error },
        ],
      },
    ],
    [testcases],
  );

  return (
    <form
      id="filters"
      className="filters"
      aria-label="Filter testcases"
      onSubmit={(event) => event.preventDefault()}
    >
      {groups
        .filter((group) => showResults || group.key !== 'result')
        .map((group) => (
          <FilterSelect
            key={group.key}
            id={`${group.key}-filter`}
            label={group.label}
            options={group.options}
            value={filters[group.key]}
            open={opened === group.key}
            onOpenChange={(open) => setOpened(open ? group.key : null)}
            onChange={(value) => onChange({ ...filters, [group.key]: value })}
          />
        ))}
      <label className="search-field" htmlFor="search">
        <span className="visually-hidden">Search Testcases</span>
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        <input
          id="search"
          type="search"
          placeholder="Search names or instructions"
          autoComplete="off"
          value={filters.search}
          onChange={(event) =>
            onChange({ ...filters, search: event.target.value })
          }
        />
      </label>
      <button
        id="clear-filters"
        type="button"
        className="text-button"
        disabled={!Object.values(filters).some(Boolean)}
        onClick={() => {
          setOpened(null);
          onClear();
        }}
      >
        Clear filters
      </button>
    </form>
  );
}
