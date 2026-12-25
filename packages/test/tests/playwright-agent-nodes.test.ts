import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScreenshotItem } from '@midscene/core';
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
  const frame = {
    screenshot: ScreenshotItem.create(
      'data:image/png;base64,ZmFpbHVyZQ==',
      Date.now(),
    ),
    shotSize: { width: 800, height: 600 },
    shrunkShotToLogicalRatio: 1,
  };
  const analysis = '截图中只有两条追问，第三条未出现。';
  function fixture(
    testRunner: { analyzeOnFailure?: boolean } = { analyzeOnFailure: true },
    agentOpts: {
      onTaskStartTip?: (tip: string) => Promise<void> | void;
    } = {},
  ) {
    const request = rs.fn(
      async (
        _body: { messages: unknown[] },
        _options: { signal: AbortSignal },
      ) => ({
        choices: [{ message: { role: 'assistant', content: analysis } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }),
    );
    const agent = new PlaywrightAgent(createPage().page, {
      testRunner,
      ...agentOpts,
      generateReport: false,
      forceChromeSelectRendering: false,
      forceSameTabNavigation: false,
      aiContexts: { ask: 'private-ask-context' },
      modelConfig: {
        MIDSCENE_MODEL_NAME: 'default-model',
        MIDSCENE_MODEL_API_KEY: 'test',
        MIDSCENE_MODEL_BASE_URL: 'https://model.invalid/v1',
        MIDSCENE_MODEL_RETRY_COUNT: '0',
        MIDSCENE_INSIGHT_MODEL_NAME: 'diagnosis-model',
        MIDSCENE_INSIGHT_MODEL_API_KEY: 'test',
        MIDSCENE_INSIGHT_MODEL_BASE_URL: 'https://insight.invalid/v1',
        MIDSCENE_INSIGHT_MODEL_RETRY_COUNT: '0',
      },
      createOpenAIClient: async () => ({
        chat: { completions: { create: request } },
      }),
    });
    const capture = rs.spyOn(agent, 'getUIContext').mockResolvedValue(frame);
    const record = rs
      .spyOn(agent, 'recordToReport')
      .mockResolvedValue(undefined);
    const ask = rs.spyOn(agent, 'ask');
    const aiAsk = rs.spyOn(agent, 'aiAsk');
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: PlaywrightAgent,
        getAgent: () => agent,
      }),
    );
    const run = async (
      options: Record<string, unknown> = {},
      defaultTimeoutMs?: number,
    ) => {
      const result = await runCollectedCase(
        collected([
          step('playwright', { script: 'export default () => 1' }),
          step('playwright', {
            strategy: 'script-only',
            intent,
            script:
              "export default () => { const privateValue = 'never-send'; throw new Error('Missing item at https://example.com/?code=123', { cause: new Error('nth(2) timed out, token=private-token') }); }",
            ...options,
          }),
        ]),
        {
          resolveNode: registry.require.bind(registry),
          context: undefined,
          defaultTimeoutMs,
        },
      );
      expect(ask).not.toHaveBeenCalled();
      expect(aiAsk).not.toHaveBeenCalled();
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[1].status).toBe('failed');
      const error = sanitizeReportError(result.steps[1].error);
      return { error, aiAnalysis: result.steps[1].report?.aiAnalysis };
    };
    return { agent, run, request, capture, record, testRunner, registry };
  }

  it('uses the recorded failure frame and persists the diagnosis alongside the original cause', async () => {
    const { agent, run, request } = fixture();
    const { error, aiAnalysis } = await run();
    expect(agent.getUIContext).toHaveBeenCalledTimes(1);
    expect(agent.recordToReport).toHaveBeenNthCalledWith(2, intent, {
      screenshotBase64: frame.screenshot.base64,
      abortSignal: expect.any(AbortSignal),
    });
    expect(request).toHaveBeenCalledTimes(1);
    const [body] = request.mock.calls[0];
    expect(body).toMatchObject({
      model: 'diagnosis-model',
      messages: [
        {
          role: 'system',
          content: expect.not.stringMatching(/playwright/i),
        },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: frame.screenshot.base64 } },
            { type: 'text', text: expect.any(String) },
          ],
        },
      ],
    });
    expect(agent.metrics).toMatchObject({ calls: 1, totalTokens: 12 });
    expect(agent.dump.executions.flatMap(({ tasks }) => tasks)).toMatchObject([
      {
        subType: 'FailureAnalysis',
        usage: { intent: 'insight', total_tokens: 12 },
      },
    ]);
    const prompt = JSON.stringify(body.messages);
    expect(prompt).toContain(intent);
    expect(prompt).toContain('Missing item');
    expect(prompt).toContain('nth(2) timed out');
    expect(prompt).not.toMatch(
      /private-ask-context|never-send|private-token|example.com|midscene-playwright\.ts/,
    );
    expect(error.cause?.message).toContain('Missing item');
    expect(aiAnalysis).toBe(analysis);
  });

  it.each(['step', 'agent', 'unconfigured', 'invalid config'])(
    'keeps recording without calling the model when disabled by %s',
    async (reason) => {
      const { agent, run, request, testRunner } = fixture();
      if (reason === 'unconfigured')
        rs.spyOn(agent.modelConfigManager, 'getModelConfig').mockReturnValue({
          ...agent.modelConfigManager.getModelConfig('insight'),
          modelName: '',
        });
      if (reason === 'invalid config')
        rs.spyOn(agent.modelConfigManager, 'getModelConfig').mockImplementation(
          () => {
            throw new Error('no model');
          },
        );
      if (reason === 'agent') testRunner.analyzeOnFailure = false;
      const { aiAnalysis } = await run({ analyzeOnFailure: reason !== 'step' });
      expect(agent.getUIContext).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      expect(agent.recordToReport).toHaveBeenLastCalledWith(intent, {
        abortSignal: expect.any(AbortSignal),
      });
      expect(aiAnalysis).toBeUndefined();
    },
  );

  it('does not analyze gotoUrl failures when Playwright analysis is enabled', async () => {
    const { registry, agent, request, capture } = fixture();
    const goto = rs
      .spyOn(agent.interface.underlyingPage, 'goto')
      .mockRejectedValue(new Error('navigation failed'));
    const result = await runCollectedCase(
      collected([step('gotoUrl', { url: 'https://example.com/' })]),
      { resolveNode: registry.require.bind(registry), context: undefined },
    );
    expect(goto).toHaveBeenCalledTimes(1);
    expect(result.steps[0].status).toBe('failed');
    expect(result.steps[0].report?.aiAnalysis).toBeUndefined();
    expect(capture).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not send old scripts to a model until the agent or step opts in', async () => {
    const { agent, run, request } = fixture({});
    expect((await run()).aiAnalysis).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(agent.recordToReport).toHaveBeenLastCalledWith(intent, {
      abortSignal: expect.any(AbortSignal),
    });
    expect((await run({ analyzeOnFailure: true })).aiAnalysis).toBe(analysis);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('skips file loading and compilation errors, keeping their original local evidence', async () => {
    const { agent, run, request } = fixture();
    await run({ script: undefined, file: './private-missing-file.ts' });
    await run({ script: 'const broken = ;' });
    expect(request).not.toHaveBeenCalled();
    expect(agent.recordToReport).toHaveBeenCalledTimes(4);
  });

  it('omits input values, paths, stacks and old frames but keeps the locator', async () => {
    const { capture, run, request } = fixture();
    const message =
      'Missing item at /tmp/private-path/file.ts\nCall log:\n  - fill "private-text"\n  - waiting for locator(".item").nth(2)\n    at fn (/tmp/other-secret.ts:2:2)';
    capture.mockResolvedValue({
      ...frame,
      screenshotSequence: [
        ScreenshotItem.create('old-frame', Date.now()),
        frame.screenshot,
      ],
    });
    await run({
      script: `export default () => { throw new Error(${JSON.stringify(message)}); }`,
    });
    const prompt = JSON.stringify(request.mock.calls[0][0].messages);
    expect(prompt).not.toMatch(/private-text|private-path|other-secret/);
    expect(prompt).toContain('nth(2)');
    expect(prompt).not.toContain('old-frame');
    expect(prompt).toContain(frame.screenshot.base64);
  });

  it.each(['capture', 'model'])(
    'keeps the original failure on %s errors',
    async (reason) => {
      const { capture, run, request } = fixture();
      if (reason === 'capture')
        capture.mockRejectedValue(new Error('page closed'));
      else request.mockRejectedValue(new Error('unavailable'));
      const { error, aiAnalysis } = await run();
      expect(request).toHaveBeenCalledTimes(reason === 'capture' ? 0 : 1);
      expect(aiAnalysis).toBeUndefined();
      expect(error.cause?.cause?.message).toContain('nth(2) timed out');
    },
  );

  it.each(['capture', 'record', 'model'])(
    'preserves the script error when %s stalls beyond the Step budget',
    async (stage) => {
      const { capture, record, run, request } = fixture();
      const stall = () => new Promise<never>(() => {});
      if (stage === 'capture') capture.mockImplementation(stall);
      if (stage === 'record')
        record.mockResolvedValueOnce(undefined).mockImplementation(stall);
      if (stage === 'model') request.mockImplementation(stall);
      const { error, aiAnalysis } = await run({}, 500);
      expect(error.code).toBe('NODE_EXECUTION_ERROR');
      expect(error.cause?.message).toContain('Missing item');
      expect(aiAnalysis).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(stage === 'model' ? 1 : 0);
      if (stage === 'model')
        expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    },
  );

  it('does not attribute a late failure screenshot to the next step after diagnostic timeout', async () => {
    const { agent, record, registry } = fixture({ analyzeOnFailure: false });
    record.mockRestore();
    let releaseLateCapture: ((base64: string) => void) | undefined;
    let captureCount = 0;
    rs.spyOn(agent.interface, 'screenshotBase64').mockImplementation(() => {
      captureCount += 1;
      if (captureCount === 1) {
        return new Promise<string>((resolve) => {
          releaseLateCapture = resolve;
        });
      }
      return Promise.resolve('data:image/png;base64,bmV4dA==');
    });
    // Release Step 1's slow screenshot while Step 2 is actively running and listening.
    rs.spyOn(agent.interface.underlyingPage, 'title').mockImplementation(
      async () => {
        expect(releaseLateCapture).toBeDefined();
        releaseLateCapture?.('data:image/png;base64,bGF0ZQ==');
        await new Promise((resolve) => setTimeout(resolve, 25));
        return 'Example';
      },
    );

    const result = await runCollectedCase(
      collected([
        {
          ...step('playwright', {
            strategy: 'script-only',
            intent: 'Late failing step',
            script: "export default () => { throw new Error('Missing item'); }",
          }),
          meta: { continueOnError: true, timeoutMs: 250 },
        },
        step('playwright', {
          intent: 'Next step after continue-on-error',
          script: `export default async ({ page }) => {
            await page.title();
            return 'next-ok';
          }`,
        }),
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: undefined,
      },
    );

    expect(result.steps[0].status).toBe('failed');
    expect(sanitizeReportError(result.steps[0].error).cause?.message).toContain(
      'Missing item',
    );
    expect(result.steps[1].status).toBe('success');
    expect(result.steps[1].output?.data).toBe('next-ok');
    const step2ExecutionIds = (result.steps[1].report?.traces ?? []).map(
      (trace) => trace.executionId,
    );
    expect(step2ExecutionIds).toHaveLength(1);
    const step2Execution = agent.dump.executions.find(
      (exec) => exec.id === step2ExecutionIds[0],
    );
    expect(step2Execution?.name).toBe(
      'Log - Next step after continue-on-error',
    );
    expect(
      agent.dump.executions.some(
        (exec) => exec.name === 'Log - Late failing step',
      ),
    ).toBe(false);
  });

  it('does not attribute a late FailureAnalysis runner update to the next step when onTaskStartTip exceeds the diagnostic budget', async () => {
    let releaseStartTip: (() => void) | undefined;
    const { agent, record, registry, request } = fixture(
      { analyzeOnFailure: true },
      {
        onTaskStartTip: () =>
          new Promise<void>((resolve) => {
            releaseStartTip = resolve;
          }),
      },
    );
    record.mockRestore();
    rs.spyOn(agent.interface, 'screenshotBase64').mockResolvedValue(
      'data:image/png;base64,bmV4dA==',
    );
    // Release the stalled FailureAnalysis onTaskStartTip while Step 2 is active and listening.
    rs.spyOn(agent.interface.underlyingPage, 'title').mockImplementation(
      async () => {
        expect(releaseStartTip).toBeDefined();
        releaseStartTip?.();
        await new Promise((resolve) => setTimeout(resolve, 25));
        return 'Example';
      },
    );

    const result = await runCollectedCase(
      collected([
        {
          ...step('playwright', {
            strategy: 'script-only',
            intent: 'Late failing analysis step',
            script: "export default () => { throw new Error('Missing item'); }",
          }),
          meta: { continueOnError: true, timeoutMs: 250 },
        },
        step('playwright', {
          intent: 'Next step after late onTaskStartTip',
          script: `export default async ({ page }) => {
            await page.title();
            return 'next-ok';
          }`,
        }),
      ]),
      {
        resolveNode: registry.require.bind(registry),
        context: undefined,
      },
    );

    expect(result.steps[0].status).toBe('failed');
    expect(sanitizeReportError(result.steps[0].error).cause?.message).toContain(
      'Missing item',
    );
    expect(result.steps[0].report?.aiAnalysis).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(result.steps[1].status).toBe('success');
    expect(result.steps[1].output?.data).toBe('next-ok');
    const step2ExecutionIds = (result.steps[1].report?.traces ?? []).map(
      (trace) => trace.executionId,
    );
    expect(step2ExecutionIds).toHaveLength(1);
    const step2Execution = agent.dump.executions.find(
      (exec) => exec.id === step2ExecutionIds[0],
    );
    expect(step2Execution?.name).toBe(
      'Log - Next step after late onTaskStartTip',
    );
    const step2Tasks = step2Execution?.tasks ?? [];
    expect(step2Tasks.some((task) => task.subType === 'FailureAnalysis')).toBe(
      false,
    );
  });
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

it('validates and executes an intent-only YAML step inheriting Agent playwrightStrategy: ai-only through the test runner', async () => {
  const { page } = createPage();
  const runWithStrategy = async (
    playwrightStrategy?: 'auto-fallback' | 'script-only' | 'ai-only',
  ) => {
    const agent = createMockMidsceneAgent();
    agent.aiAct.mockResolvedValue(undefined);
    agent.recordToReport.mockResolvedValue(undefined);
    const registry = new NodeRegistry(
      createMidsceneNodes({
        agentClass: PlaywrightAgent,
        getAgent: () => ({
          ...agent,
          interface: { underlyingPage: page },
          ...(playwrightStrategy ? { testRunner: { playwrightStrategy } } : {}),
        }),
      }),
    );
    const resolveNode = registry.require.bind(registry);
    const directory = mkdtempSync(
      fileURLToPath(new URL('./pw-strategy-', import.meta.url)),
    );
    try {
      const absolutePath = join(directory, 'flow.yaml');
      writeFileSync(
        absolutePath,
        `cases:
  - name: inherit-ai-only
    steps:
      - playwright:
          intent: Open search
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
      return { result, agent };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  const inherited = await runWithStrategy('ai-only');
  expect(inherited.result.status).toBe('success');
  expect(inherited.agent.aiAct).toHaveBeenCalledTimes(1);
  expect(inherited.agent.aiAct).toHaveBeenCalledWith(
    'Open search',
    expect.objectContaining({ cacheable: false }),
  );
  expect(inherited.result.steps[0].output).toEqual({
    summary: 'AI intent succeeded: Open search',
  });

  const fallbackDefault = await runWithStrategy(undefined);
  expect(fallbackDefault.result.status).toBe('failed');
  expect(fallbackDefault.agent.aiAct).not.toHaveBeenCalled();
  expect(fallbackDefault.result.steps[0].error?.message).toContain(
    'playwright.script or playwright.file',
  );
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
