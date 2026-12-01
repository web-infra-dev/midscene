import type { TestRunReportDump } from '@midscene/core';
import { describe, expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestReportFixture } from '../../../e2e/fixtures/test-report.mjs';
import { AttemptMenu, AttemptSelect } from './attempt-select';
import { flattenRunnerCases } from './model';

const item = flattenRunnerCases(
  createTestReportFixture({
    sources: [
      {
        reportId: 'agent',
        scopeId: 'attempt-2',
        executionIds: ['execution'],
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
  }) as TestRunReportDump,
)[0];

describe('many-attempt navigation', () => {
  it('collapses more than 3 attempts into a status-icon picker trigger and selectable menu', () => {
    const attempts = Array.from({ length: 8 }, (_, attemptIndex) => ({
      ...item.finalAttempt!,
      attemptIndex,
      attemptId: `attempt-${attemptIndex}`,
      status: attemptIndex === 7 ? ('success' as const) : ('failed' as const),
    }));
    const triggerHtml = renderToStaticMarkup(
      <AttemptSelect
        item={{ ...item, testCase: { ...item.testCase, attempts } }}
        selectedAttempt={attempts[7]}
        onSelectAttempt={() => {}}
      />,
    );
    expect(triggerHtml).toContain('aria-label="Select attempt"');
    expect(triggerHtml).toContain('aria-haspopup="dialog"');
    expect(triggerHtml).toContain('runner-step-status is-success');
    expect(triggerHtml).toContain('Attempt 8');
    expect(triggerHtml).toContain('8/8');
    expect(triggerHtml).not.toContain('<select');

    const menuHtml = renderToStaticMarkup(
      <AttemptMenu
        label="Attempts"
        options={attempts.map((attempt) => ({
          value: attempt.attemptIndex,
          label: `Attempt ${attempt.attemptIndex + 1}`,
          status: attempt.status,
          durationMs: attempt.durationMs,
          selected: attempt.attemptIndex === 7,
          select: () => {},
        }))}
        onSelect={() => {}}
      />,
    );
    expect(menuHtml.match(/<button /g)).toHaveLength(8);
    expect(menuHtml).toContain('aria-current="true"');
    expect(menuHtml).toContain('Attempt 1');
    expect(menuHtml).toContain('Attempt 8');
    expect(menuHtml).toContain('runner-step-status is-failed');
    expect(menuHtml).toContain('runner-step-status is-success');
  });
});
