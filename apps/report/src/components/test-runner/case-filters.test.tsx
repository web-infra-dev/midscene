import { describe, expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { CaseSearch } from './case-filters';

describe('overview search', () => {
  it.each(['', 'checkout'])(
    'enables clearing only a nonempty query (%s)',
    (query) => {
      const html = renderToStaticMarkup(
        <CaseSearch query={query} onQueryChange={() => {}} />,
      );
      expect(html).toContain('Search projects, files, cases, and details');
      expect(html).toContain(`value="${query}"`);
      expect(html).toContain('aria-label="Clear breakdown search"');
      expect(html.includes('disabled=""')).toBe(!query);
    },
  );
});
