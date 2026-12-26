import type {
  TestRunReportDocument,
  TestRunReportDocumentPlan,
  TestRunReportDump,
} from '@midscene/core';
import { describe, expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createOverviewReportFixture,
  createTestReportFixture,
} from '../../../e2e/fixtures/test-report.mjs';
import type { PlaywrightTasks } from '../../types';
import { buildRunnerVisualIndex, flattenRunnerCases } from './model';
import {
  OverviewCaseFilmstrip,
  getCaseVisualFrames,
  getThumbnailIndices,
} from './overview-case-steps';
import {
  type OverviewFilters,
  buildOverviewProjects,
  createOverviewState,
  fileAttention,
  fileDisplayName,
  fileRecoveredAfterFailure,
  filterOverviewProjects,
  getOverviewCaseSummary,
  getOverviewProjectStatus,
  getOverviewProjectSummary,
  getSelectedOverviewProject,
  groupOverviewProjects,
  projectRecoveredAfterFailure,
  selectOverviewProject,
  toggleOverviewFiles,
} from './overview-model';
import { ProjectBreakdownTree } from './project-breakdown';
import { ProjectNavigation } from './project-navigation';

const source = {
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
};
const fixture = () => createTestReportFixture(source) as TestRunReportDump;
const options: OverviewFilters = {
  query: '',
};
const plan = (
  documentId: string,
  sourcePath = `${documentId}.yaml`,
): TestRunReportDocumentPlan => ({
  documentId,
  sourcePath,
  retry: { scope: 'case', count: 0 },
  beforeAll: [],
  afterAll: [],
  cases: [],
});

describe('Overview screenshot evidence', () => {
  const makeFrames = () => {
    const item = flattenRunnerCases(fixture())[0];
    const attempt = item.finalAttempt!;
    const executions = (
      [
        [attempt.beforeEach[0], 6],
        [attempt.steps[0], 1],
        [attempt.afterEach[0], 3],
      ] as const
    ).map(([step, count]) => {
      step.agentDetails = [{ reportId: 'report', executionId: step.id }];
      return {
        id: step.id,
        tasks: Array.from({ length: count }, () => ({
          type: step.node,
          uiContext: { screenshot: { base64: 'data:image/png;base64,AA==' } },
        })),
      };
    });
    const index = buildRunnerVisualIndex([
      {
        reportId: 'report',
        get: () => ({ executions }),
      } as unknown as PlaywrightTasks,
    ]);
    return { item, attempt, index };
  };

  it('keeps original screenshot numbers and includes a failed step before successful teardown', () => {
    const { item, attempt, index } = makeFrames();
    item.status = 'failed';
    attempt.steps[0].status = 'failed';
    const frames = getCaseVisualFrames(item, index);
    expect(frames).toHaveLength(10);
    expect(getThumbnailIndices(frames)).toEqual([0, 3, 5, 6, 9]);
    const html = renderToStaticMarkup(
      <OverviewCaseFilmstrip item={item} frames={frames} onOpen={() => {}} />,
    );
    expect(html).toContain('Open screenshot 7: aiAct (failed step)');
    expect(html).toContain('Open screenshot 10: order.cleanup"');
    expect(html).toContain('View all 10 screenshots');
  });

  it('does not attribute a failure without screenshots to another step', () => {
    const { item, attempt, index } = makeFrames();
    item.status = 'failed';
    attempt.steps[0].status = 'failed';
    attempt.steps[0].agentDetails = [];
    const frames = getCaseVisualFrames(item, index);
    const html = renderToStaticMarkup(
      <OverviewCaseFilmstrip item={item} frames={frames} onOpen={() => {}} />,
    );
    expect(html).not.toContain('(failed step)');
    expect(html).toContain('Open screenshot 9: order.cleanup');
  });
});

describe('Detailed Case summaries', () => {
  it('shows the primary failure reason and the owning Step', () => {
    const dump = fixture();
    const testCase = dump.projects[0].documents[0].cases[0];
    testCase.status = 'failed';
    const attempt = testCase.attempts.at(-1)!;
    attempt.status = 'failed';
    attempt.steps[0].status = 'failed';
    attempt.steps[0].error = {
      name: 'Error',
      code: 'NODE_EXECUTION_ERROR',
      message: 'Node execution failed',
      cause: {
        name: 'AssertionError',
        message: 'Expected cart count 1, received 0',
      },
    };
    const summary = getOverviewCaseSummary(flattenRunnerCases(dump)[0]);
    expect(summary).toMatchObject({
      label: attempt.steps[0].node,
      message: 'Expected cart count 1, received 0',
      tone: 'danger',
      stepId: attempt.steps[0].id,
    });
    expect(summary?.label).not.toContain('Step failed');
  });

  it('omits earlier failures after a successful retry', () => {
    expect(
      getOverviewCaseSummary(flattenRunnerCases(fixture())[0]),
    ).toBeUndefined();
  });

  it('shows a final cleanup error instead of a recovered Step failure', () => {
    const dump = fixture();
    const testCase = dump.projects[0].documents[0].cases[0];
    testCase.status = 'failed';
    const attempt = testCase.attempts.at(-1)!;
    attempt.status = 'failed';
    attempt.hostErrors = [
      {
        phase: 'cleanup',
        error: { name: 'Error', message: 'Browser disposal failed' },
      },
    ];
    expect(getOverviewCaseSummary(flattenRunnerCases(dump)[0])).toMatchObject({
      label: 'Case failed',
      message: 'Browser disposal failed',
      tone: 'danger',
      stepId: undefined,
    });
  });

  it('includes a not-run reason without inventing a failure for passing Cases', () => {
    const item = flattenRunnerCases(fixture())[1];
    expect(getOverviewCaseSummary(item)).toBeUndefined();
    expect(
      getOverviewCaseSummary({
        ...item,
        status: 'not-run',
        testCase: {
          ...item.testCase,
          notRunReason: 'Blocked by document setup',
        },
      }),
    ).toMatchObject({
      message: 'Blocked by document setup',
      tone: 'muted',
    });
  });
});
const extraFile = (
  documentId: string,
  sourcePath = `${documentId}.yaml`,
  durationMs?: number,
): TestRunReportDocument => ({
  documentId,
  sourcePath,
  status: 'success',
  beforeAll: [],
  afterAll: [],
  cases: [],
  durationMs,
});
const projectsFor = (dump: TestRunReportDump) =>
  buildOverviewProjects(dump, flattenRunnerCases(dump));

describe('Project → File → Case overview', () => {
  it('does not mistake an aggregate failed Project status for an independent Project error', () => {
    const dump = fixture();
    const project = dump.projects[0];
    project.status = 'failed';
    project.lifecycle!.status = 'failed';
    project.documents[0].status = 'failed';
    project.documents[0].cases[0].status = 'failed';
    project.documents[0].cases.push({
      caseId: 'bail',
      name: 'Bailed',
      caseIndex: 2,
      status: 'not-run',
      notRunReason: 'bail',
      attempts: [],
    });
    const projects = projectsFor(dump);
    expect(projects[0].hasScopeError).toBe(false);
    const result = filterOverviewProjects(projects, {
      ...options,
    });
    expect(result[0].files[0].cases.map((item) => item.status)).toEqual([
      'failed',
      'passed',
      'not-run',
    ]);
    expect(projects[0].issues).toEqual([]);
  });

  it('recovers missing selected Case definitions from an existing failed file plan without mutating the dump', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.status = 'failed';
    const documentPlan = plan(document.documentId, document.sourcePath);
    documentPlan.cases.push({
      caseId: 'never-started',
      name: 'Never started',
      caseIndex: 9,
      selected: true,
      tags: [],
      beforeEach: [],
      steps: [],
      afterEach: [],
    });
    document.plan = documentPlan;
    const cases = flattenRunnerCases(dump);
    expect(cases.at(-1)).toMatchObject({
      status: 'not-run',
      testCase: { name: 'Never started', attempts: [] },
    });
    expect(document.cases).toHaveLength(2);
    expect(projectsFor(dump)[0].files[0].totalCaseCount).toBe(3);
  });

  it('treats a recovered File as passed and warns only at the affected scope', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.cases = [document.cases[1]];
    const { cases: _cases, ...attempt } = document;
    document.attempts = [
      { ...attempt, status: 'failed', attemptIndex: 0 },
      { ...attempt, status: 'success', attemptIndex: 1 },
    ];
    const projects = projectsFor(dump);
    expect(projects[0].files[0]).toMatchObject({
      status: 'passed',
      retryCount: 1,
      retryPassedCount: 0,
    });
    expect(
      createOverviewState(projects).expandedFileKeys.has(
        projects[0].files[0].key,
      ),
    ).toBe(true);
    expect(fileRecoveredAfterFailure(projects[0].files[0])).toBe(true);
    expect(projectRecoveredAfterFailure(projects[0])).toBe(true);
    expect(fileAttention(projects[0].files[0], true)).toBe('1 retry');
    expect(fileAttention(projects[0].files[0])).toContain('2 file attempts');
    expect(projects[0].cases[0].firstPass).toBe(true);
    expect(
      filterOverviewProjects(projects, options)[0].files[0].cases,
    ).toHaveLength(1);
  });

  it('sums recorded Case attempt durations while retaining the File wall-clock duration', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.cases[0].attempts[1].startedAt = '2026-08-20T08:01:00.000Z';
    document.cases[0].attempts[1].endedAt = '2026-08-20T08:01:03.000Z';
    document.cases[0].attempts[1].durationMs = 3000;
    const project = projectsFor(dump)[0];
    expect(project.cases[0].durationMs).toBe(4000);
    expect(project.files[0].durationMs).toBe(5000);
  });

  it('follows Markdown document order, then appends plan-only files and collection errors', () => {
    const dump = fixture();
    const project = dump.projects[0];
    project.documents.push(extraFile('empty', 'different/checkout.yaml'));
    project.plans = [
      plan('unexecuted'),
      plan('empty', 'different/checkout.yaml'),
      plan('checkout-document', 'checkout.yaml'),
    ];
    project.collectionErrors = [
      {
        sourcePath: 'broken.yaml',
        error: { name: 'ParseError', message: 'Unclosed mapping' },
      },
    ];
    const [view] = projectsFor(dump);
    expect(view.files.map((file) => file.sourcePath)).toEqual([
      'checkout.yaml',
      'different/checkout.yaml',
      'unexecuted.yaml',
      'broken.yaml',
    ]);
    expect(view.files.map((file) => file.totalCaseCount)).toEqual([
      2,
      0,
      0,
      undefined,
    ]);
    expect(view.files.at(-1)).toMatchObject({
      hasScopeError: true,
      status: 'failed',
      issues: [
        { message: 'Unclosed mapping', title: 'File collection failed' },
      ],
    });
    expect(view.issues).toEqual([]);
  });

  it('resolves plan aliases in source order and only appends each unrepresented plan once', () => {
    const dump = fixture();
    const project = dump.projects[0];
    const original = project.documents[0];
    const logical = plan('logical');
    const direct = plan(original.documentId);
    const embedded = plan('embedded');
    const pending = plan('pending');
    original.plan = undefined;
    original.logicalDocumentId = logical.documentId;
    project.documents.push({
      ...extraFile('second', 'second.yaml'),
      plan: embedded,
    });
    project.plans = [
      logical,
      direct,
      plan('logical'),
      plan('second'),
      plan('embedded'),
      pending,
      plan('pending'),
    ];

    const files = projectsFor(dump)[0].files;
    expect(files).toHaveLength(3);
    expect(files[0].document?.plan).toBe(logical);
    expect(files[1].document?.plan).toBe(embedded);
    expect(files[2].document?.plan).toBe(pending);
    expect(files.map((file) => file.cases.length)).toEqual([2, 0, 0]);

    project.plans = [direct, logical];
    expect(projectsFor(dump)[0].files[0].document?.plan).toBe(direct);
  });

  it('retains planned not-run cases and their original route identities', () => {
    const dump = fixture();
    const planned = plan('planned');
    planned.cases = [
      {
        caseId: 'planned-case',
        name: 'Planned case',
        caseIndex: 2,
        selected: true,
        tags: [],
        beforeEach: [],
        steps: [],
        afterEach: [],
      },
      {
        caseId: 'filtered-out',
        name: 'Filtered',
        caseIndex: 3,
        selected: false,
        tags: [],
        beforeEach: [],
        steps: [],
        afterEach: [],
      },
    ];
    dump.projects[0].plans = [planned];
    dump.projects[0].lifecycle!.setupError = {
      name: 'Error',
      message: 'Browser unavailable',
    };
    const cases = flattenRunnerCases(dump);
    expect(
      cases.find((item) => item.testCase.caseId === 'planned-case'),
    ).toMatchObject({
      key: 'web-demo:planned:planned-case',
      status: 'not-run',
      testCase: { notRunReason: 'project-setup-failed', attempts: [] },
    });
    expect(cases.some((item) => item.testCase.caseId === 'filtered-out')).toBe(
      false,
    );
    const result = filterOverviewProjects(projectsFor(dump), {
      ...options,
    });
    expect(
      result[0].files
        .flatMap((file) => file.cases)
        .map((item) => item.testCase.caseId),
    ).toEqual(['checkout-case', 'first-pass-case', 'planned-case']);
  });

  it('keeps independent calls and cross-project files isolated even at the same source path', () => {
    const dump = fixture();
    const original = dump.projects[0].documents[0];
    dump.projects[0].documents.push({
      ...original,
      documentId: 'checkout-document:second-run',
      logicalDocumentId: original.documentId,
      documentRunId: 'second-run',
    });
    const second = structuredClone(dump.projects[0]);
    second.projectId = 'second-project';
    dump.projects.push(second);
    const projects = projectsFor(dump);
    expect(projects.map((item) => item.files.length)).toEqual([2, 2]);
    expect(
      new Set(projects.flatMap((item) => item.files.map((file) => file.key)))
        .size,
    ).toBe(4);
    dump.projects[0].collectionErrors = [
      {
        sourcePath: original.sourcePath,
        error: { name: 'Error', message: 'Ambiguous collection failure' },
      },
    ];
    expect(projectsFor(dump)[0].files).toHaveLength(3);
  });

  it('counts file retries separately from Cases that actually recovered from failure', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.attemptIndex = 1;
    for (const item of document.cases) {
      item.attempts = [structuredClone(item.attempts.at(-1)!)];
      item.attempts[0].attemptIndex = 1;
    }
    const cases = flattenRunnerCases(dump);
    expect(cases.map((item) => item.status)).toEqual(['passed', 'passed']);
    const [project] = projectsFor(dump);
    expect(project.files[0]).toMatchObject({
      retryCount: 1,
      retryPassedCount: 0,
      passedCount: 2,
    });
    expect(project).toMatchObject({
      passedCount: 2,
      failedCount: 0,
      notRunCount: 0,
    });
  });

  it('shows file cleanup failure with 100% Case pass rate and zero Failed Cases', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.status = 'failed';
    document.teardownErrors = [{ name: 'Error', message: 'Dispose failed' }];
    const projects = projectsFor(dump);
    expect(projects[0].files[0]).toMatchObject({
      passedCount: 2,
      totalCaseCount: 2,
      hasScopeError: true,
      status: 'failed',
    });
    const result = filterOverviewProjects(projects, {
      ...options,
    });
    expect(result[0].files[0].cases).toHaveLength(2);
    expect(result[0].files[0].item.issues[0].message).toBe('Dispose failed');
    expect(projects[0].failedCount).toBe(0);
  });

  it('keeps collection errors visible without inventing Cases or a 100% pass rate', () => {
    const dump = fixture();
    dump.projects[0].documents = [];
    dump.projects[0].collectionErrors = [
      {
        sourcePath: 'bad.yaml',
        error: { name: 'Error', message: 'Cannot parse YAML' },
      },
    ];
    const projects = projectsFor(dump);
    const result = filterOverviewProjects(projects, {
      ...options,
      query: 'parse',
    });
    expect(result).toHaveLength(1);
    expect(result[0].files[0].cases).toEqual([]);
    expect(result[0].files[0].item.totalCaseCount).toBeUndefined();
    expect(projects[0].cases).toHaveLength(0);
  });

  it('preserves Not run context under failed file scopes but does not count it as Failed', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.status = 'failed';
    document.hostErrors = [
      {
        phase: 'setup',
        error: { name: 'Error', message: 'Device offline' },
      },
    ];
    document.cases[0].status = 'not-run';
    document.cases[0].attempts = [];
    const projects = projectsFor(dump);
    const result = filterOverviewProjects(projects, {
      ...options,
    });
    expect(result[0].files[0].cases.map((item) => item.status)).toEqual([
      'not-run',
      'passed',
    ]);
    expect(projects[0]).toMatchObject({
      failedCount: 0,
      notRunCount: 1,
      passedCount: 1,
    });
  });

  it('searches parents and errors while leaving full-file rates unchanged', () => {
    const projects = projectsFor(fixture());
    const query = filterOverviewProjects(projects, {
      ...options,
      query: 'Web regression',
    });
    expect(query[0].files[0].cases.map((item) => item.testCase.name)).toEqual([
      'Checkout with retry',
      'Verify cart summary',
    ]);
    expect(query[0].files[0].item).toBe(projects[0].files[0]);
    expect(query[0].files[0].item.passedCount).toBe(2);
    const retry = filterOverviewProjects(projects, {
      ...options,
      query: 'Inventory',
    });
    expect(retry[0].files[0].cases[0].testCase.name).toBe(
      'Checkout with retry',
    );
    expect(
      filterOverviewProjects(projects, {
        ...options,
        query: 'checkout.yaml',
      })[0].files[0].cases,
    ).toHaveLength(2);
    expect(
      filterOverviewProjects(projects, { ...options, query: 'missing query' }),
    ).toEqual([]);
    expect(retry[0].files[0].cases).toHaveLength(1);
  });

  it('preserves Project and File report order and sorts Cases by definition without mutating the dump', () => {
    const dump = fixture();
    const project = dump.projects[0];
    project.documents.push(extraFile('z-first', 'z.yaml', 200));
    project.plans = [
      plan('z-first', 'z.yaml'),
      plan('checkout-document', 'checkout.yaml'),
    ];
    project.documents[0].cases.reverse();
    const second = structuredClone(project);
    second.projectId = 'alpha';
    second.name = 'Alpha';
    dump.projects.push(second);
    const before = project.documents[0].cases.map((item) => item.caseId);
    const result = filterOverviewProjects(projectsFor(dump), options);
    expect(result.map((item) => item.item.project.name)).toEqual([
      'Web regression',
      'Alpha',
    ]);
    for (const item of result) {
      expect(item.files.map((file) => file.item.sourcePath)).toEqual([
        'checkout.yaml',
        'z.yaml',
      ]);
      expect(
        item.files[0].cases.map((item) => item.testCase.caseIndex),
      ).toEqual([0, 1]);
    }
    expect(project.documents[0].cases.map((item) => item.caseId)).toEqual(
      before,
    );
  });

  it('keeps inline YAML and Agent-only source reports honest', () => {
    const dump = fixture();
    dump.projects[0].documents[0].sourcePath = '<inline-yaml>';
    expect(fileDisplayName(projectsFor(dump)[0].files[0])).toBe('Inline YAML');
    const document = dump.projects[0].documents[0];
    document.documentId = 'source-1:agent-report';
    document.sourcePath = '/reports/original.html';
    document.scopeReportIds = ['report'];
    expect(projectsFor(dump)[0].files[0].sourceKind).toBe('agent');
  });

  it.each(['compact', 'detailed'] as const)(
    'renders aligned semantic tables with identical %s Case sets and scoped file errors',
    (displayMode) => {
      const dump = fixture();
      dump.projects[0].collectionErrors = [
        {
          sourcePath: 'broken.yaml',
          error: { name: 'Error', message: 'Bad YAML' },
        },
      ];
      const projects = projectsFor(dump);
      const state = createOverviewState(projects);
      const html = renderToStaticMarkup(
        <ProjectBreakdownTree
          projects={filterOverviewProjects(projects, state)}
          visualIndex={buildRunnerVisualIndex([])}
          caseDisplayMode={displayMode}
          expandedFileKeys={state.expandedFileKeys}
          query=""
          onToggleFile={() => {}}
          hasActiveFilters={false}
          onResetFilters={() => {}}
          onOpenCase={() => {}}
        />,
      );
      expect(html.match(/data-case-key=/g)).toHaveLength(2);
      expect(html).toContain('<table');
      expect(html).toContain('<colgroup>');
      expect(html).not.toContain('Sort by Files');
      expect(html).not.toContain('Sort files');
      expect(html).toContain('Bad YAML');
      expect(html).not.toContain('0 / 0');
      expect(html.match(/title="checkout.yaml"/g)).toHaveLength(1);
      expect(html.includes('variant="overview"')).toBe(false);
      expect(html).toContain('Checkout with retry');
      expect(html).not.toContain('Retry history');
      expect(html).toContain('Verify cart summary');
      expect(html).not.toContain('Inventory was not ready.');
      expect(html).toContain('<small>1 retry</small>');
      expect(html.includes('Open step 1:')).toBe(displayMode === 'detailed');
      expect(html.includes('2 attempts')).toBe(displayMode === 'detailed');
      expect(html).not.toContain('AI call');
    },
  );

  it('counts retries without the initial attempt', () => {
    const dump = fixture();
    const attempts = dump.projects[0].documents[0].cases[0].attempts;
    attempts.unshift({ ...attempts[0], attemptId: 'initial' });
    const projects = projectsFor(dump);
    const state = createOverviewState(projects);
    const html = renderToStaticMarkup(
      <ProjectBreakdownTree
        projects={filterOverviewProjects(projects, state)}
        visualIndex={buildRunnerVisualIndex([])}
        caseDisplayMode="compact"
        expandedFileKeys={state.expandedFileKeys}
        query=""
        onToggleFile={() => {}}
        hasActiveFilters={false}
        onResetFilters={() => {}}
        onOpenCase={() => {}}
      />,
    );
    expect(html).toContain('<small>2 retries</small>');
  });

  it('summarizes blocked cases and empty files even when collapsed', () => {
    const projects = projectsFor(
      createOverviewReportFixture(source) as TestRunReportDump,
    );
    const state = createOverviewState(projects);
    const render = (expandedFileKeys: Set<string>) =>
      renderToStaticMarkup(
        <ProjectBreakdownTree
          projects={filterOverviewProjects(projects, state)}
          visualIndex={buildRunnerVisualIndex([])}
          caseDisplayMode="compact"
          expandedFileKeys={expandedFileKeys}
          query=""
          onToggleFile={() => {}}
          hasActiveFilters={false}
          onResetFilters={() => {}}
          onOpenCase={() => {}}
        />,
      );
    const collapsed = render(new Set());
    expect(collapsed).toContain('3/5 passed, 1 failed, 1 not run');
    expect(collapsed).toContain('>Setup failed</button>');
    expect(collapsed).not.toContain('>1 not run</span>');
    expect(collapsed).toContain('aria-label="0 passed, 0 failed, 1 not run"');
    expect(collapsed).not.toContain('>1 failed</span>');
    expect(collapsed).toContain('aria-label="1 passed, 1 failed, 0 not run"');
    expect(collapsed).toContain('Case count unknown');
    expect(collapsed).toContain('No cases collected');
    expect(collapsed).not.toContain('Expand file empty.yaml');
    const expanded = render(new Set(state.expandedFileKeys));
    expect(expanded).toContain('Open Blocked by document setup');
    expect(expanded.match(/class="runner-file-duration"><\/td>/g)).toHaveLength(
      2,
    );
    expect(expanded).toContain('>0ms</td>');
    expect(expanded).not.toContain('Open the case to inspect');
    expect(expanded).not.toContain('No cases were collected for this file.');
    const mixed = projects[0].files.find((file) => file.failedCount === 1)!;
    mixed.notRunCount = 1;
    mixed.totalCaseCount = 3;
    const mixedHtml = render(new Set());
    expect(mixedHtml).not.toContain('>1 not run</span>');
    expect(mixedHtml).toContain('aria-label="1 passed, 1 failed, 1 not run"');
    expect(mixedHtml).not.toContain('>1 failed</span>');
  });

  it('keeps cases matched by file name without repeating the file path', () => {
    const projects = projectsFor(fixture());
    const state = { ...createOverviewState(projects), query: 'check' };
    const html = renderToStaticMarkup(
      <ProjectBreakdownTree
        projects={filterOverviewProjects(projects, state)}
        visualIndex={buildRunnerVisualIndex([])}
        caseDisplayMode="compact"
        expandedFileKeys={state.expandedFileKeys}
        query={state.query}
        onToggleFile={() => {}}
        hasActiveFilters
        onResetFilters={() => {}}
        onOpenCase={() => {}}
      />,
    );
    expect(html).toContain('Verify cart summary');
    expect(html).not.toContain('Source file:');
  });

  it('keeps filtered rows concise with an inline failure summary', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    const testCase = document.cases[0];
    document.status = 'failed';
    testCase.status = 'failed';
    const attempt = testCase.attempts.at(-1)!;
    attempt.status = 'failed';
    attempt.steps[0].status = 'failed';
    attempt.steps[0].error = {
      name: 'Error',
      message: 'Detailed failure belongs in the Case inspector',
    };
    const projects = projectsFor(dump);
    const state = {
      ...createOverviewState(projects),
      query: 'Detailed failure belongs',
    };
    const html = renderToStaticMarkup(
      <ProjectBreakdownTree
        projects={filterOverviewProjects(projects, state)}
        visualIndex={buildRunnerVisualIndex([])}
        caseDisplayMode="compact"
        expandedFileKeys={state.expandedFileKeys}
        query={state.query}
        onToggleFile={() => {}}
        hasActiveFilters
        onResetFilters={() => {}}
        onOpenCase={() => {}}
      />,
    );
    expect(html.match(/data-case-key=/g)).toHaveLength(1);
    expect(html).toContain('at the failed Step');
    expect(html).toContain('runner-file-case-total');
    expect(html.replace(/<[^>]*>/g, '')).not.toMatch(/\d+%/);
    expect(html).not.toContain('matching of');
    expect(html).toContain('Detailed failure belongs in the Case inspector');
    expect(html).not.toContain('runner-file-sort-icon');
  });
});

describe('overview project navigation', () => {
  it('includes every nonzero outcome without counting retried Cases twice', () => {
    const base = projectsFor(fixture())[0];
    const mixed = {
      ...base,
      cases: Array.from({ length: 6 }, () => base.cases[0]),
      passedCount: 3,
      retryPassedCount: 1,
      failedCount: 2,
      notRunCount: 1,
    };
    expect(getOverviewProjectSummary(mixed)).toBe(
      '6 cases · 3 passed · 2 failed · 1 not run',
    );
    const html = renderToStaticMarkup(
      <ProjectNavigation
        projects={[mixed, { ...mixed, key: 'another-project' }]}
        collapsedGroups={new Set()}
        onSelect={() => {}}
        onToggleGroup={() => {}}
      />,
    );
    expect(
      html.match(/title="6 cases · 3 passed · 2 failed · 1 not run"/g),
    ).toHaveLength(2);
    expect(html).toContain(`aria-describedby="project-summary-${mixed.key}"`);
    expect(html).toContain('id="project-summary-another-project"');
  });

  it('omits zero outcomes and keeps Case totals for empty or wholly not-run Projects', () => {
    const base = projectsFor(fixture())[0];
    const empty = {
      ...base,
      cases: [],
      passedCount: 0,
      retryPassedCount: 0,
      failedCount: 0,
      notRunCount: 0,
    };
    expect(getOverviewProjectSummary(empty)).toBe('0 cases');
    expect(
      getOverviewProjectSummary({
        ...empty,
        cases: base.cases,
        notRunCount: base.cases.length,
      }),
    ).toBe(`${base.cases.length} cases · ${base.cases.length} not run`);
    expect(
      getOverviewProjectSummary({
        ...empty,
        cases: base.cases,
        passedCount: base.cases.length,
        retryPassedCount: base.cases.length,
      }),
    ).toBe(`${base.cases.length} cases · ${base.cases.length} passed`);
  });

  it('groups Projects by final outcome, keeping recovered Projects in Passed', () => {
    const base = projectsFor(fixture())[0];
    const project = (key: string, changes = {}) => ({
      ...base,
      key,
      failedCount: 0,
      retryPassedCount: 0,
      notRunCount: 0,
      hasScopeError: false,
      ...changes,
    });
    const projects = [
      project('passed'),
      project('retried', { retryPassedCount: 1 }),
      project('failed', { hasScopeError: true }),
      project('not-run', { notRunCount: 1 }),
    ];
    expect(
      groupOverviewProjects(projects).map((group) => [
        group.status,
        group.projects.map((item) => item.key),
      ]),
    ).toEqual([
      ['failed', ['failed']],
      ['passed', ['passed', 'retried']],
      ['not-run', ['not-run']],
    ]);
    expect(getSelectedOverviewProject(projects)?.key).toBe('failed');
    expect(
      getSelectedOverviewProject(
        projects.filter((item) => item.key !== 'failed'),
      )?.key,
    ).toBe('passed');
    expect(getSelectedOverviewProject(projects, 'passed')?.key).toBe('passed');
    expect(getSelectedOverviewProject(projects, 'missing')?.key).toBe('failed');
    expect(getSelectedOverviewProject([])).toBeUndefined();
  });

  it('shows matching Project counts beside each navigation group instead of the module title', () => {
    const base = projectsFor(fixture())[0];
    const project = (key: string, changes = {}) => ({
      ...base,
      key,
      failedCount: 0,
      retryPassedCount: 0,
      notRunCount: 0,
      hasScopeError: false,
      ...changes,
    });
    const html = renderToStaticMarkup(
      <ProjectNavigation
        projects={[
          project('passed-1'),
          project('retried', { retryPassedCount: 1 }),
          project('failed', { hasScopeError: true }),
          project('passed-2'),
        ]}
        selectedKey="failed"
        collapsedGroups={new Set()}
        onSelect={() => {}}
        onToggleGroup={() => {}}
      />,
    );
    expect(html).toContain('<h2>Project</h2>');
    for (const [label, count] of [
      ['Failed', 1],
      ['Passed', 3],
    ]) {
      expect(html).toContain(`<span>${label}</span><span>${count}</span>`);
      expect(html).toContain(`Collapse ${label} projects (${count})`);
    }
    expect(html.indexOf('Collapse Failed projects (1)')).toBeLessThan(
      html.indexOf('Collapse Passed projects (3)'),
    );
    expect(html).toContain('aria-label="Passed after retry"');
    expect(html).not.toContain('runner-recovery-warning');
  });

  it('keeps a project with only file errors in the Failed navigation group', () => {
    const base = projectsFor(fixture())[0];
    const project = {
      ...base,
      failedCount: 0,
      notRunCount: 0,
      retryPassedCount: 0,
      files: base.files.map((file) => ({ ...file, hasScopeError: true })),
    };
    expect(getOverviewProjectStatus(project)).toBe('failed');
  });

  it('changes the selected project while preserving the query and expanded Files', () => {
    const initial = {
      ...createOverviewState(projectsFor(fixture())),
      query: 'checkout',
    };
    const next = selectOverviewProject(initial, 'another-project');
    expect(next.selectedProjectKey).toBe('another-project');
    expect(next.query).toBe('checkout');
    expect(next.expandedFileKeys).toBe(initial.expandedFileKeys);
  });
});

describe('visible File expansion', () => {
  it('opens Files by default even when every Case passed on the first try', () => {
    const dump = fixture();
    const document = dump.projects[0].documents[0];
    document.cases = [document.cases[1]];
    const projects = projectsFor(dump);
    const file = projects[0].files[0];
    expect(file.status).toBe('passed');
    expect(fileRecoveredAfterFailure(file)).toBe(false);
    expect(createOverviewState(projects).expandedFileKeys.has(file.key)).toBe(
      true,
    );
  });

  it('collapses all visible Files while preserving hidden Files and other Projects', () => {
    const initial = new Set(['web:a', 'web:b', 'web:hidden', 'mobile:a']);
    expect(toggleOverviewFiles(initial, ['web:a', 'web:b'])).toEqual(
      new Set(['web:hidden', 'mobile:a']),
    );
    expect(initial.size).toBe(4);
  });

  it('expands all visible Files when the visible set is partially expanded', () => {
    const initial = new Set(['web:a', 'mobile:a']);
    expect(toggleOverviewFiles(initial, ['web:a', 'web:b'])).toEqual(
      new Set(['web:a', 'web:b', 'mobile:a']),
    );
  });

  it('preserves expansion for an empty result and supports expanding a fully collapsed set', () => {
    const initial = new Set(['mobile:a']);
    expect(toggleOverviewFiles(initial, [])).toEqual(initial);
    expect(toggleOverviewFiles(initial, ['web:a', 'web:b'])).toEqual(
      new Set(['mobile:a', 'web:a', 'web:b']),
    );
  });
});
