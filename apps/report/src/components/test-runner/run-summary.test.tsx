import type { TestRunReportDump } from '@midscene/core';
import { describe, expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunOutcomeDetails } from './run-summary';
import { PassRing } from './studio-primitives';

describe('Case result ring', () => {
  it('allocates separate SVG segments for failed, unrun and passed cases', () => {
    const html = renderToStaticMarkup(
      <PassRing passed={3} failed={1} notRun={1} />,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('data-segment="failed"');
    expect(html).toContain('stroke="var(--runner-danger)"');
    expect(html).toContain('data-segment="not-run"');
    expect(html).toContain('stroke="var(--runner-subtle)"');
    expect(html).toContain('data-segment="passed"');
    expect(html).toContain('stroke="var(--runner-success)"');
  });

  it('keeps unrun cases neutral when no case failed', () => {
    const html = renderToStaticMarkup(
      <PassRing passed={4} failed={0} notRun={1} />,
    );
    expect(html).not.toContain('data-segment="failed"');
    expect(html).toContain('data-segment="not-run"');
    expect(html).toContain('data-segment="passed"');
  });
});

describe('run outcome details', () => {
  const dump = {
    status: 'failed',
    summary: { passed: 8, failed: 2, notRun: 0 },
    projects: [{}, {}, {}, {}],
  } as TestRunReportDump;

  it('keeps recovered cases within Passed instead of adding a fourth outcome', () => {
    const html = renderToStaticMarkup(
      <RunOutcomeDetails dump={dump} recoveredCount={1} totalFileCount={7} />,
    );
    expect(html.match(/<dt>/g)).toHaveLength(3);
    expect(html).toContain('<dt>Passed</dt><dd>8</dd>');
    expect(html).toContain('<dt>Failed</dt><dd>2</dd>');
    expect(html).toContain('<dt>Not run</dt><dd>0</dd>');
    expect(html).toContain('1 passed after retry · included in Passed');
    expect(html).toContain('4 projects · 7 files');
  });

  it('explains a failed run even when no case failed', () => {
    const html = renderToStaticMarkup(
      <RunOutcomeDetails
        dump={{ ...dump, summary: { ...dump.summary, failed: 0 } }}
        recoveredCount={0}
        totalFileCount={7}
      />,
    );
    expect(html).toContain('Run failed outside case execution.');
    expect(html).not.toContain('passed after retry');
  });
});
