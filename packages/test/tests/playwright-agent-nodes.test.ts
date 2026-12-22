import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as PlaywrightAgents from '@midscene/web/playwright/agent';
import { describe, expect, it } from '@rstest/core';
import { NodeRegistry, collectWorkflowDocument } from '../src';
import { runCollectedCase } from '../src/engine/run-collected-case';
import { type MidsceneUIAgent, createMidsceneNodes } from '../src/midscene';
import { createMockMidsceneAgent } from './mock-midscene-agent';
import { collected, createPage, step } from './playwright-node-helpers';

const { PlaywrightAgent, PlaywrightBrowserAgent } = createRequire(
  import.meta.url,
)('@midscene/web/playwright/agent') as typeof PlaywrightAgents;

describe('Playwright Agent Node registration', () => {
  for (const agentClass of [PlaywrightAgent, PlaywrightBrowserAgent]) {
    it(`registers and executes browser Nodes through ${agentClass.name}`, async () => {
      const { page, pageMock } = createPage();
      const agent = Object.assign(Object.create(agentClass.prototype), {
        interface: { underlyingPage: page },
        _prepareForTestRunner() {},
        _createReportSource: async () => undefined,
        flushReport: async () => undefined,
        // No report listener is needed for this browser-only fixture.
        addDumpUpdateListener: undefined,
        testRunner: {
          getCookieProfile: ({ profile }: { profile: string }) => {
            expect(profile).toBe('login');
            return [
              {
                name: 'session',
                value: 'secret',
                domain: 'example.com',
                path: '/',
              },
            ];
          },
        },
      });
      const nodes = createMidsceneNodes({ agentClass, getAgent: () => agent });
      const names = nodes.map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining([
          'aiAct',
          'aiTap',
          'wait',
          'gotoUrl',
          'setCookies',
          'clearCookies',
          'setViewportSize',
        ]),
      );
      expect(new Set(names).size).toBe(names.length);
      const registry = new NodeRegistry(nodes);
      const result = await runCollectedCase(
        collected([
          step('setCookies', { profile: 'login' }),
          step('gotoUrl', { url: '/chat' }),
          step('setViewportSize', { width: 1440, height: 900 }),
        ]),
        { resolveNode: registry.require.bind(registry), context: undefined },
      );
      expect(result.status).toBe('success');
      expect(JSON.stringify(result)).not.toContain('secret');
      expect(page.context().addCookies).toHaveBeenCalled();
      expect(pageMock.goto).toHaveBeenCalledWith(
        'https://example.com/chat',
        expect.any(Object),
      );
      expect(pageMock.setViewportSize).toHaveBeenCalledWith({
        width: 1440,
        height: 900,
      });

      const next = createPage();
      agent.interface.underlyingPage = next.page;
      const nextResult = await runCollectedCase(
        collected([step('clearCookies', {})]),
        { resolveNode: registry.require.bind(registry), context: undefined },
      );
      expect(nextResult.status).toBe('success');
      expect(next.browserContext.clearCookies).toHaveBeenCalled();
    });
  }
});

it('runs TypeScript and preserves Playwright assertion failures in the Step', async () => {
  const { page } = createPage();
  type Listener = Parameters<
    NonNullable<MidsceneUIAgent['addDumpUpdateListener']>
  >[0];
  const listeners = new Set<Listener>();
  const screenshots: string[] = [];
  const agent = {
    ...createMockMidsceneAgent(),
    interface: { underlyingPage: page },
    addDumpUpdateListener(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async recordToReport(title: string) {
      screenshots.push(title);
      const id = `screenshot-${screenshots.length}`;
      for (const listener of listeners) listener('', { id });
    },
  };
  const registry = new NodeRegistry(
    createMidsceneNodes({ agentClass: PlaywrightAgent, getAgent: () => agent }),
  );
  const result = await runCollectedCase(
    collected([
      step('playwright', {
        intent: 'Read the page title',
        script: `export default async ({ page, context, expect, signal }) => {
  const title: string = await page.title()
  expect(context).toBe(page.context())
  expect(signal.aborted).toBe(false)
  return title
}`,
      }),
      step('playwright', {
        intent: 'Check the page title',
        script: `type Label = string
export default async function checkTitle({ page, expect }) {
  const label: Label = 'Wrong'
  expect(await page.title()).toBe(label)
}`,
      }),
    ]),
    { resolveNode: registry.require.bind(registry), context: undefined },
  );
  expect(screenshots).toEqual(['Read the page title', 'Check the page title']);
  expect(result.steps[0].output?.summary).toBe('Read the page title');
  expect(listeners.size).toBe(0);
  expect(result.steps.map((step) => step.report?.traces)).toEqual([
    [{ type: 'midscene-execution', executionId: 'screenshot-1' }],
    [{ type: 'midscene-execution', executionId: 'screenshot-2' }],
  ]);
  expect(result.steps[0].output?.data).toBe('Example');
  expect(result.steps[1].status).toBe('failed');
  expect(result.steps[1].error?.cause).toMatchObject({
    message: expect.stringMatching(
      /midscene-playwright\.ts:4:[\s\S]*Wrong[\s\S]*Example/,
    ),
    stack: expect.stringContaining('at checkTitle (midscene-playwright.ts:4:'),
  });
});

it('keeps the failed file script, recovery and final screenshot in the same YAML Step', async () => {
  const { page } = createPage();
  const agent = createMockMidsceneAgent();
  const events: string[] = [];
  let listener:
    | Parameters<NonNullable<MidsceneUIAgent['addDumpUpdateListener']>>[0]
    | undefined;
  const emit = (id: string) => {
    events.push(id);
    listener?.('', { id });
  };
  agent.aiAct.mockImplementation(async () => {
    emit('act');
    return 'not script data';
  });
  agent.recordToReport.mockImplementation(async (title) => emit(title!));
  const driver = {
    ...agent,
    interface: {
      underlyingPage: Object.assign(page, {
        context: () => ({ pages: () => [page] }),
        isClosed: () => false,
        async click() {
          throw new Error('page.click: Timeout 100ms exceeded.');
        },
      }),
    },
    addDumpUpdateListener(fn: NonNullable<typeof listener>) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
  };
  const registry = new NodeRegistry(
    createMidsceneNodes({
      agentClass: PlaywrightAgent,
      getAgent: () => driver,
    }),
  );
  const resolveNode = registry.require.bind(registry);
  const directory = mkdtempSync(
    fileURLToPath(new URL('./pw-script-', import.meta.url)),
  );
  try {
    const absolutePath = join(directory, 'flow.yaml');
    writeFileSync(
      join(directory, 'click.ts'),
      "export default async ({ page }) => {\n  await page.click('#old-button');\n};",
    );
    writeFileSync(
      absolutePath,
      `cases:
  - name: recovery
    steps:
      - playwright:
          intent: Open search
          aiFallback: true
          file: ./click.ts
      - playwright: "export default async ({ page }) => await page.title()"
`,
    );
    const document = collectWorkflowDocument(
      { projectId: 'project', sourcePath: 'flow.yaml', absolutePath },
      { resolveNode },
    );
    const result = await runCollectedCase(document.cases[0], {
      resolveNode,
      context: undefined,
    });
    expect(result.status).toBe('success');
    expect(agent.aiAct).toHaveBeenCalledTimes(1);
    expect(agent.recordToReport).toHaveBeenNthCalledWith(
      1,
      'Playwright failed: Open search',
      {
        content: 'page.click: Timeout 100ms exceeded.',
      },
    );
    expect(events).toEqual([
      'Playwright failed: Open search',
      'act',
      'AI fallback succeeded: Open search',
      'Playwright',
    ]);
    expect(result.steps[0].report?.traces.map((t) => t.executionId)).toEqual(
      events.slice(0, 3),
    );
    expect(result.steps[0].output).toEqual({
      summary:
        'AI fallback succeeded: Open search (page.click: Timeout 100ms exceeded.)',
    });
    expect(result.steps[1].output?.data).toBe('Example');
    expect(listener).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(['js', 'ts'])(
  'runs the same .%s module inline and relative to its YAML file',
  async (extension) => {
    const { page } = createPage();
    const agent = createMockMidsceneAgent();
    agent.recordToReport.mockResolvedValue(undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: PlaywrightAgent,
        getAgent: () => ({
          ...agent,
          interface: { underlyingPage: page },
        }),
      }),
    );
    const resolveNode = registry.require.bind(registry);
    const directory = mkdtempSync(
      fileURLToPath(new URL('./pw-script-', import.meta.url)),
    );
    try {
      const absolutePath = join(directory, 'flow.yaml');
      // Entry scripts must run even if the project's TS configuration is broken.
      writeFileSync(join(directory, 'tsconfig.json'), '{ invalid json');
      const script = [
        "import { definePlaywrightScript } from '@midscene/web/playwright/test';",
        "import { title } from './helper.cjs';",
        'export default definePlaywrightScript(async ({ page, expect, params }) => {',
        '  expect(await page.title()).toBe(title);',
        '  return { title, params };',
        '});',
      ].join('\n');
      writeFileSync(
        join(directory, 'helper.cjs'),
        "exports.title = 'Example';",
      );
      writeFileSync(join(directory, `check.${extension}`), script);
      writeFileSync(
        absolutePath,
        `cases:
  - name: check
    steps:
      - playwright:
          intent: Verify the example page
          file: ./check.${extension}
          params:
            expectedMin: 2
      - playwright:
          file: ./check.${extension}
          params:
            exactCount: 4
      - playwright: |
          ${script.replaceAll('\n', '\n          ')}
`,
      );
      const document = collectWorkflowDocument(
        { projectId: 'project', sourcePath: 'cases/flow.yaml', absolutePath },
        { resolveNode },
      );
      const run = () =>
        runCollectedCase(document.cases[0], {
          resolveNode,
          context: undefined,
        });
      const result = await run();
      expect(agent.recordToReport).toHaveBeenCalledTimes(3);
      expect(agent.recordToReport).toHaveBeenNthCalledWith(
        1,
        'Verify the example page',
      );
      expect(agent.recordToReport).toHaveBeenNthCalledWith(2, 'Playwright');
      expect(result.steps.map((step) => step.output?.summary)).toEqual([
        'Verify the example page',
        'Ran Playwright script',
        'Ran Playwright script',
      ]);
      expect(result.steps.map((step) => step.output?.data)).toEqual([
        { title: 'Example', params: { expectedMin: 2 } },
        { title: 'Example', params: { exactCount: 4 } },
        { title: 'Example', params: {} },
      ]);
      writeFileSync(
        join(directory, `check.${extension}`),
        script.replace('toBe(title)', 'toBe("Wrong")'),
      );
      const failed = await run();
      expect(failed.steps[0].error?.cause).toMatchObject({
        message: expect.stringContaining(`check.${extension}:4:`),
        stack: expect.stringContaining(`check.${extension}:4:`),
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
