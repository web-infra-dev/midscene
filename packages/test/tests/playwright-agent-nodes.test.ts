import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as PlaywrightAgents from '@midscene/web/playwright/agent';
import { describe, expect, it, rs } from '@rstest/core';
import { NodeRegistry, collectWorkflowDocument } from '../src';
import { runCollectedCase } from '../src/engine/run-collected-case';
import { type MidsceneUIAgent, createMidsceneNodes } from '../src/midscene';
import { sanitizeReportError } from '../src/report';
import { createMockMidsceneAgent } from './mock-midscene-agent';
import { collected, createPage, step } from './playwright-node-helpers';

const { PlaywrightAgent, PlaywrightBrowserAgent } = createRequire(
  import.meta.url,
)('@midscene/web/playwright/agent') as typeof PlaywrightAgents;

describe('Playwright failure analysis', () => {
  const intent = '检查三条追问';
  const frame = { screenshot: { base64: 'failure-frame' } };
  const analysis = '截图中只有两条追问，第三条未出现。';
  function fixture() {
    const agent = {
      ...createMockMidsceneAgent(),
      interface: { underlyingPage: createPage().page },
      testRunner: { analyzeOnFailure: true },
      modelConfigManager: {
        getModelConfig: rs.fn(() => ({ modelName: 'configured' })),
      },
      ask: rs.fn(async (_prompt: string, _options: unknown) => analysis),
      getUIContext: rs.fn(async () => frame),
    };
    agent.recordToReport.mockResolvedValue(undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: PlaywrightAgent,
        getAgent: () => agent,
      }),
    );
    const run = async (options: Record<string, unknown> = {}) => {
      const result = await runCollectedCase(
        collected([
          step('playwright', { script: 'return 1' }),
          step('playwright', {
            intent,
            script:
              "const privateValue = 'never-send'; throw new Error('Missing item at https://example.com/?code=123', { cause: new Error('nth(2) timed out, token=private-token') })",
            ...options,
          }),
        ]),
        { resolveNode: registry.require.bind(registry), context: undefined },
      );
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[1].status).toBe('failed');
      const error = sanitizeReportError(result.steps[1].error);
      expect(error.cause?.message).toContain('Missing item');
      return error;
    };
    return { agent, run };
  }

  it('uses the recorded failure frame and persists the diagnosis alongside the original cause', async () => {
    const { agent, run } = fixture();
    const error = await run();
    expect(agent.getUIContext).toHaveBeenCalledTimes(1);
    expect(agent.recordToReport).toHaveBeenNthCalledWith(2, intent, {
      screenshotBase64: frame.screenshot.base64,
    });
    expect(agent.ask).toHaveBeenCalledTimes(1);
    const [prompt, options] = agent.ask.mock.calls[0];
    expect(options).toMatchObject({
      uiContext: frame,
      domIncluded: false,
      screenshotIncluded: true,
    });
    expect(prompt).toContain(intent);
    expect(prompt).toContain('Missing item');
    expect(prompt).toContain('nth(2) timed out');
    expect(prompt).not.toMatch(
      /never-send|private-token|example.com|midscene-playwright\.ts/,
    );
    expect(error.cause?.aiAnalysis).toBe(analysis);
    expect(sanitizeReportError(error).cause?.aiAnalysis).toBe(analysis);
  });

  it.each(['step', 'agent', 'unconfigured'])(
    'keeps recording without calling the model when disabled by %s',
    async (reason) => {
      const { agent, run } = fixture();
      if (reason === 'unconfigured')
        agent.modelConfigManager.getModelConfig.mockReturnValue({
          modelName: '',
        });
      if (reason === 'agent') agent.testRunner.analyzeOnFailure = false;
      const error = await run({ analyzeOnFailure: reason !== 'step' });
      expect(agent.getUIContext).not.toHaveBeenCalled();
      expect(agent.ask).not.toHaveBeenCalled();
      expect(agent.recordToReport).toHaveBeenLastCalledWith(intent);
      expect(error.cause?.aiAnalysis).toBeUndefined();
    },
  );

  it.each(['capture', 'model', 'timeout'])(
    'keeps the original failure on %s errors',
    async (reason) => {
      const { agent, run } = fixture();
      const controller = new AbortController();
      const timeout = rs
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValue(controller.signal);
      try {
        if (reason === 'capture')
          agent.getUIContext.mockRejectedValue(new Error('page closed'));
        if (reason === 'model')
          agent.ask.mockRejectedValue(new Error('unavailable'));
        if (reason === 'timeout')
          agent.ask.mockImplementation(async () => {
            controller.abort();
            return new Promise<string>(() => {});
          });
        const error = await run();
        expect(agent.ask).toHaveBeenCalledTimes(reason === 'capture' ? 0 : 1);
        expect(error.cause?.aiAnalysis).toBeUndefined();
        expect(error.cause?.cause?.message).toContain('nth(2) timed out');
      } finally {
        timeout.mockRestore();
      }
    },
  );
});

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
        script: `const title: string = await page.title()
expect(context).toBe(page.context())
expect(signal.aborted).toBe(false)
return title`,
      }),
      step('playwright', {
        intent: 'Check the page title',
        script: `type Label = string
const label: Label = 'Wrong'
expect(await page.title()).toBe(label)`,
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
      /midscene-playwright\.ts:3:[\s\S]*Wrong[\s\S]*Example/,
    ),
    stack: expect.stringContaining('at playwright (midscene-playwright.ts:3:'),
  });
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
        'export default definePlaywrightScript(async ({ page, expect }) => {',
        '  expect(await page.title()).toBe(title);',
        '  return title;',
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
      expect(agent.recordToReport).toHaveBeenCalledTimes(2);
      expect(agent.recordToReport).toHaveBeenNthCalledWith(
        1,
        'Verify the example page',
      );
      expect(agent.recordToReport).toHaveBeenNthCalledWith(2, 'Playwright');
      expect(result.steps.map((step) => step.output?.summary)).toEqual([
        'Verify the example page',
        'Ran Playwright script',
      ]);
      expect(result.steps.map((step) => step.output?.data)).toEqual([
        'Example',
        'Example',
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
