import type { TestRunReportDump } from '@midscene/core';
import { describe, expect, it, rs } from '@rstest/core';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createOverviewReportFixture } from '../../../e2e/fixtures/test-report.mjs';
import { CaseNavigation } from './case-navigation';
import { flattenRunnerCases } from './model';
import { buildOverviewProjects } from './overview-model';

// Render portal contents inline so these tests exercise the actual navigation menu.
rs.mock('antd', () => ({
  Popover: ({
    children,
    content,
  }: { children: ReactNode; content: ReactNode }) => (
    <>
      {children}
      {content}
    </>
  ),
}));

const fixture = () => {
  const dump = createOverviewReportFixture({
    sources: [
      {
        reportId: 'report',
        executionIds: ['execution'],
        scopeId: 'scope',
        sourcePath: 'agent.html',
      },
    ],
    metrics: {
      modelCallCount: 0,
      modelTimeMs: 0,
      promptTokens: 0,
      cachedInputTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    },
  }) as TestRunReportDump;
  return buildOverviewProjects(dump, flattenRunnerCases(dump));
};

describe('case navigation', () => {
  it('lists every Case by Project with its final result, including not-run Cases', () => {
    const projects = fixture();
    const html = renderToStaticMarkup(
      <CaseNavigation
        projects={projects}
        currentCaseKey={projects[0].cases[0].key}
        onOpenCase={() => {}}
      />,
    );
    expect(html.match(/aria-label="Open /g)).toHaveLength(6);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('title="checkout.yaml"');
    expect(html).toContain('title="blocked.yaml"');
    expect(html.match(/aria-label="Passed"/g)).toHaveLength(4);
    expect(html).not.toContain('aria-label="Passed after retry"');
    expect(html).not.toContain('runner-case-index');
    expect(html).toContain('aria-label="Failed"');
    expect(html).toContain('aria-label="Not run"');
    expect(html.indexOf('Web regression')).toBeLessThan(
      html.indexOf('Mobile regression'),
    );
    expect(html).not.toContain('broken.yaml');
  });

  it('uses Case identity rather than names to mark the current item across Projects and Files', () => {
    const projects = fixture();
    const duplicate = projects[1].cases[0];
    duplicate.testCase.name = projects[0].cases[0].testCase.name;
    const html = renderToStaticMarkup(
      <CaseNavigation
        projects={projects}
        currentCaseKey={duplicate.key}
        onOpenCase={() => {}}
      />,
    );
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain(
      'aria-current="page" aria-label="Open Checkout with retry in Mobile regression',
    );
  });

  it('keeps complete long names and paths in tooltips and accessible names', () => {
    const projects = fixture();
    const item = projects[0].cases[0];
    item.testCase.name = 'A long case name '.repeat(30);
    item.document.sourcePath = `${'nested/'.repeat(30)}checkout.yaml`;
    const html = renderToStaticMarkup(
      <CaseNavigation
        projects={projects}
        currentCaseKey={item.key}
        onOpenCase={() => {}}
      />,
    );
    expect(html).toContain(`title="${item.testCase.name}"`);
    expect(html).toContain(`title="${item.document.sourcePath}"`);
    expect(html).toContain(
      `aria-label="Open ${item.testCase.name} in Web regression`,
    );
  });

  it('offers the picker only when another Case is available', () => {
    const projects = fixture();
    const render = (values: typeof projects) =>
      renderToStaticMarkup(
        <CaseNavigation
          projects={values}
          currentCaseKey={projects[0].cases[0].key}
          onOpenCase={() => {}}
        />,
      );
    expect(render(projects)).toContain('aria-label="View all cases"');
    expect(render(projects)).toContain('aria-expanded="false"');
    expect(render([])).toBe('');
    expect(render([{ ...projects[0], cases: [projects[0].cases[0]] }])).toBe(
      '',
    );
  });
});
