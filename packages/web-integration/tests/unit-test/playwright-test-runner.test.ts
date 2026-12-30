import {
  gotoUrlInputSchema as puppeteerGotoUrlInputSchema,
  setCookiesInputSchema as puppeteerSetCookiesInputSchema,
} from '@/puppeteer/test-runner';
import { describe, expect, it, rs } from '@rstest/core';
import type { Page } from 'playwright';
import { PlaywrightBrowserAgent } from '../../src/playwright/browser-agent';
import { PlaywrightPageAgent } from '../../src/playwright/page-agent';
import {
  gotoUrlInputSchema,
  playwrightAgentTestRunnerNodeDefinitions,
  playwrightInputSchema,
} from '../../src/playwright/test-runner';

describe('Playwright test runner entry', () => {
  it('exposes common and browser Nodes on both Agent classes', () => {
    for (const agentClass of [PlaywrightPageAgent, PlaywrightBrowserAgent]) {
      const names = agentClass
        .getTestRunnerNodeDefinitions()
        .map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining([
          'aiAct',
          'aiTap',
          'gotoUrl',
          'playwright',
          'setCookies',
          'clearCookies',
          'setViewportSize',
        ]),
      );
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('exports platform definitions without initializing a browser', () => {
    expect(
      playwrightAgentTestRunnerNodeDefinitions.map(({ name }) => name),
    ).toEqual([
      'gotoUrl',
      'setCookies',
      'clearCookies',
      'setViewportSize',
      'playwright',
    ]);
    expect(
      gotoUrlInputSchema.parse({ url: 'https://example.com' }).waitUntil,
    ).toBe('domcontentloaded');
  });

  it('shares schemas and portable navigation semantics with Puppeteer', () => {
    expect(gotoUrlInputSchema).toBe(puppeteerGotoUrlInputSchema);
    expect(
      playwrightAgentTestRunnerNodeDefinitions.find(
        ({ name }) => name === 'setCookies',
      )?.inputSchema,
    ).toBe(puppeteerSetCookiesInputSchema);
    expect(
      gotoUrlInputSchema.parse({
        url: 'https://example.com',
        waitUntil: 'networkidle',
      }).waitUntil,
    ).toBe('networkidle');
    expect(
      gotoUrlInputSchema.parse({
        url: 'https://example.com',
        waitUntil: 'networkidle0',
      }).waitUntil,
    ).toBe('networkidle0');
  });

  it('rejects agents without a Playwright page', async () => {
    await expect(
      playwrightAgentTestRunnerNodeDefinitions[0].execute(
        {},
        { url: 'https://example.com' },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow('must return a Playwright Agent');
  });

  it('honors cancellation before operating the page', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Run cancelled'));
    await expect(
      playwrightAgentTestRunnerNodeDefinitions[0].execute(
        { interface: { underlyingPage: {} as Page } },
        gotoUrlInputSchema.parse({ url: 'https://example.com' }),
        { signal: controller.signal },
      ),
    ).rejects.toThrow('Run cancelled');
  });

  it('reports Puppeteer-only navigation values explicitly', async () => {
    const page = {
      url: () => 'about:blank',
      context: () => ({}),
    } as unknown as Page;
    await expect(
      playwrightAgentTestRunnerNodeDefinitions[0].execute(
        { interface: { underlyingPage: page } },
        gotoUrlInputSchema.parse({
          url: 'https://example.com',
          waitUntil: 'networkidle0',
        }),
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow('Playwright does not support');
  });
});

describe('playwright script Node', () => {
  const node = playwrightAgentTestRunnerNodeDefinitions.find(
    ({ name }) => name === 'playwright',
  )!;
  let captures = 0;
  const run = async (script: string, signal = new AbortController().signal) =>
    node.execute(
      {
        interface: { underlyingPage: { context: () => ({}) } },
        async recordToReport() {
          captures++;
        },
      },
      { script },
      { signal },
    );

  it('accepts a script block and rejects empty or unknown inputs', () => {
    expect(node.stringInputKey).toBe('script');
    expect(node.inputSchema).toBe(playwrightInputSchema);
    for (const input of [
      {},
      { file: 'check.yaml' },
      { file: 'check.ts', params: null },
      { script: 'return 1', params: 'invalid' },
      { file: 'check.ts', params: [1, 2] },
      { strategy: 'auto-fallback', intent: 'Check the title' },
      { strategy: 'script-only', intent: 'Check the title' },
      { intent: '  ', file: 'check.ts' },
      { intent: 123, script: 'return 1' },
      { strategy: 'ai-only', script: 'return 1' },
      { strategy: 'unknown', file: 'check.ts' },
      { mode: 'auto', intent: 'Click', script: 'return 1' },
      { aiFallback: true, intent: 'Click', script: 'return 1' },
      { script: 'return 1', file: 'check.js' },
    ]) {
      expect(playwrightInputSchema.safeParse(input).success).toBe(false);
    }
    expect(playwrightInputSchema.safeParse({ script: '  ' }).success).toBe(
      false,
    );
    expect(
      playwrightInputSchema.safeParse({ script: 'return 1', typo: 1 }).success,
    ).toBe(false);
  });

  it('accepts a nonempty intent with either script form', () => {
    for (const input of [{ file: 'sign-in.ts' }, { script: 'return 42' }]) {
      expect(
        playwrightInputSchema.parse({ ...input, intent: '  Sign in  ' }),
      ).toEqual({
        ...input,
        intent: 'Sign in',
      });
      expect(
        playwrightInputSchema.parse({
          ...input,
          intent: 'Sign in',
          strategy: 'auto-fallback',
        }),
      ).toMatchObject({ strategy: 'auto-fallback' });
    }
  });

  it('passes cloned step params through the script context and defaults to an empty object', async () => {
    const params = {
      page: 'value',
      filters: [false, 0, null],
      nested: { count: 1 },
    };
    const input = playwrightInputSchema.parse({
      script:
        'export default ({ page, context, expect, params }) => { expect(context).toBe(page.context()); params.filters.push(1); params.nested.count = 2; return params; }',
      params,
    });
    const context = {};
    await expect(
      node.execute(
        { interface: { underlyingPage: { context: () => context } } },
        input,
        { signal: new AbortController().signal },
      ),
    ).resolves.toMatchObject({
      data: {
        page: 'value',
        filters: [false, 0, null, 1],
        nested: { count: 2 },
      },
    });
    expect(input.params).toEqual({
      page: 'value',
      filters: [false, 0, null],
      nested: { count: 1 },
    });
    await expect(
      run('export default ({ params }) => params'),
    ).resolves.toMatchObject({ data: {} });
  });

  describe('AI fallback', () => {
    const intent = 'Open the search panel';
    const timeout = [
      '\u001b[31mlocator.click: Timeout 200ms exceeded.\u001b[39m',
      'Call log:',
      "  - waiting for getByRole('button', { name: 'Search' })",
    ].join('\n');
    const setup = () => {
      const controller = new AbortController();
      const page = {
        context: () => ({ pages: () => [page] }),
        isClosed: () => false,
        click: rs.fn(async () => {
          throw new Error(timeout);
        }),
      };
      const agent = {
        interface: { underlyingPage: page },
        act: rs.fn(async (_prompt: string, _options: unknown) => 'AI output'),
        recordToReport: rs.fn(async () => {}),
      };
      const execute = (
        script = 'export default async ({ page }) => { await page.click(); }',
        strategy?: 'auto-fallback' | 'script-only' | 'ai-only',
      ) =>
        node.execute(
          agent,
          { script, strategy, intent },
          { signal: controller.signal },
        );
      return { controller, agent, page, execute };
    };

    it('runs the raw intent without reading or compiling code', async () => {
      const { agent, execute, controller } = setup();
      const input = playwrightInputSchema.parse({
        strategy: 'ai-only',
        intent,
      });
      await expect(
        node.execute(agent, input, { signal: controller.signal }),
      ).resolves.toEqual({ summary: `AI intent succeeded: ${intent}` });
      expect(agent.act).toHaveBeenCalledWith(intent, {
        abortSignal: controller.signal,
        cacheable: false,
      });
      agent.act.mockRejectedValue(new Error('model offline'));
      await expect(execute('invalid syntax', 'ai-only')).rejects.toThrow(
        'model offline',
      );
      expect(agent.act).toHaveBeenCalledTimes(2);
      expect(agent.recordToReport).toHaveBeenLastCalledWith(
        `AI intent failed: ${intent}`,
      );
    });

    it('uses the runner default unless the step selects a strategy', async () => {
      const { agent, controller } = setup();
      const driver = {
        ...agent,
        testRunner: { playwrightStrategy: 'ai-only' as const },
      };
      const ctx = { signal: controller.signal };
      const script = 'export default () => 42';
      await expect(node.execute(driver, { script }, ctx)).rejects.toThrow(
        'playwright.intent',
      );
      const intentOnly = playwrightInputSchema.parse({ intent });
      await expect(node.execute(driver, intentOnly, ctx)).resolves.toEqual({
        summary: `AI intent succeeded: ${intent}`,
      });
      await expect(node.execute(agent, intentOnly, ctx)).rejects.toThrow(
        'playwright.script or playwright.file',
      );
      await node.execute(driver, { file: 'missing.ts', intent }, ctx);
      await expect(
        node.execute(driver, { strategy: 'script-only', script, intent }, ctx),
      ).resolves.toMatchObject({ data: 42 });
      expect(agent.act).toHaveBeenCalledTimes(2);
    });

    it('rejects invalid runner strategies before running code', async () => {
      const { agent, controller } = setup();
      await expect(
        node.execute(
          { ...agent, testRunner: { playwrightStrategy: 'typo' } },
          { script: 'export default () => 42', intent },
          { signal: controller.signal },
        ),
      ).rejects.toThrow(/auto-fallback/);
    });

    it('preserves cancellation when intent execution rejects', async () => {
      const { agent, execute, controller } = setup();
      agent.act.mockImplementation(async () => {
        controller.abort(new Error('cancelled'));
        throw new Error('transport failed');
      });
      await expect(execute(undefined, 'ai-only')).rejects.toThrow('cancelled');
      expect(agent.recordToReport).not.toHaveBeenCalled();
    });

    it('propagates script failures without an intent by default', async () => {
      const { agent, controller } = setup();
      await expect(
        node.execute(
          agent,
          { script: 'export default ({ page }) => page.click()' },
          { signal: controller.signal },
        ),
      ).rejects.toThrow('Timeout 200ms');
      expect(agent.act).not.toHaveBeenCalled();
    });

    it('leaves successful scripts and disabled fallback alone', async () => {
      const { agent, execute } = setup();
      await expect(execute('export default () => 42')).resolves.toEqual({
        summary: intent,
        data: 42,
      });
      await expect(
        execute(
          'export default async ({ page }) => { await page.click(); }',
          'script-only',
        ),
      ).rejects.toThrow('Timeout 200ms exceeded.');
      expect(agent.act).not.toHaveBeenCalled();
    });

    it('hands off a runtime failure once without replaying or returning AI text as data', async () => {
      const { agent, execute, controller, page } = setup();
      await expect(
        execute(
          'export default async ({ page }) => { await page.click(); } // private-source',
        ),
      ).resolves.toEqual({
        summary:
          'AI fallback succeeded: Open the search panel (locator.click: Timeout 200ms exceeded.)',
      });
      expect(page.click).toHaveBeenCalledTimes(1);
      expect(agent.act).toHaveBeenCalledTimes(1);
      const [[prompt, options]] = agent.act.mock.calls;
      expect(prompt).toContain(intent);
      expect(prompt).toContain('locator.click: Timeout 200ms exceeded.');
      expect(prompt).toContain(
        "waiting for getByRole('button', { name: 'Search' })",
      );
      expect(prompt).not.toContain('\u001b[');
      expect(prompt).not.toContain('private-source');
      expect(options).toEqual({
        abortSignal: controller.signal,
        cacheable: false,
      });
      expect(agent.recordToReport).toHaveBeenCalledTimes(2);
    });

    it.each([
      'locator.click: Error: strict mode violation: locator("button") resolved to 2 elements:',
      'page.fill: Timeout 100ms exceeded.',
      'locator.click: Element is not visible',
      'page.goto: Timeout 200ms exceeded.',
      'custom helper failed to find submit button',
    ])('recovers from runtime failure: %s', async (message) => {
      const { page, execute, agent } = setup();
      page.click.mockRejectedValue(new Error(message));
      await execute();
      expect(agent.act).toHaveBeenCalledTimes(1);
      const [[prompt]] = agent.act.mock.calls;
      expect(prompt).toContain(message);
    });

    it('truncates oversized failure messages before handing off to AI', async () => {
      const { page, execute, agent } = setup();
      page.click.mockRejectedValue(new Error('x'.repeat(3000)));
      const result = await execute();
      expect(agent.act).toHaveBeenCalledTimes(1);
      const [[prompt]] = agent.act.mock.calls;
      expect(prompt.length).toBeLessThan(2600);
      expect(result?.summary).toBeDefined();
      expect(result?.summary?.length).toBeLessThan(300);
    });

    it('handles circular error cause chains during fallback classification', async () => {
      const { page, execute, agent } = setup();
      const circular = new Error('circular failure') as Error & {
        cause?: unknown;
      };
      circular.cause = circular;
      page.click.mockRejectedValue(circular);
      await execute();
      expect(agent.act).toHaveBeenCalledTimes(1);
    });

    it.each([
      'export default ({ expect }) => { expect(1).toBe(2); }',
      'export default ({ expect }) => { try { expect(1).toBe(2); } catch (cause) { throw new Error("校验失败", { cause }); } }',
      'export default ({ expect }) => { try { expect(1).toBe(2); } catch (err) { throw new AggregateError([new Error("other"), err], "checks failed"); } }',
      'const x: = 1',
      'export default 42',
      'throw new Error("locator.click: Timeout 200ms exceeded."); export default () => {}',
    ])(
      'preserves assertion and script loading failures from %s',
      async (script) => {
        const { agent, execute } = setup();
        await expect(execute(script)).rejects.toThrow();
        expect(agent.act).not.toHaveBeenCalled();
      },
    );

    it('preserves the reason even if report capture is unavailable', async () => {
      const { agent, execute } = setup();
      agent.recordToReport.mockRejectedValue(new Error('capture failed'));
      await expect(execute()).resolves.toEqual({
        summary: expect.stringContaining(
          'locator.click: Timeout 200ms exceeded.',
        ),
      });
      expect(agent.act).toHaveBeenCalledTimes(1);
    });

    it('does not hand off a closed page', async () => {
      const { page, execute, agent } = setup();
      page.isClosed = () => true;
      await expect(execute()).rejects.toThrow('Timeout 200ms exceeded.');
      expect(agent.act).not.toHaveBeenCalled();
    });

    it('does not act on a tab opened during the failure screenshot', async () => {
      const { agent, page, execute } = setup();
      agent.recordToReport.mockImplementation(async () => {
        agent.interface.underlyingPage = { ...page };
      });
      await expect(execute()).rejects.toThrow('Timeout 200ms exceeded.');
      expect(agent.act).not.toHaveBeenCalled();
      expect(agent.recordToReport).toHaveBeenCalledTimes(1);
    });

    it('keeps the mapped script failure and the AI failure together', async () => {
      const { agent, execute } = setup();
      agent.act.mockRejectedValue(new Error('model offline'));
      await expect(execute()).rejects.toMatchObject({
        message: expect.stringMatching(
          /model offline[\s\S]*midscene-playwright\.ts:1:[\s\S]*Timeout 200ms/,
        ),
        cause: expect.objectContaining({
          message: expect.stringContaining('Timeout 200ms exceeded.'),
        }),
      });
      expect(agent.act).toHaveBeenCalledTimes(1);
    });

    it('honors cancellation before and during handoff', async () => {
      const { agent, controller, execute } = setup();
      agent.recordToReport.mockImplementation(async () =>
        controller.abort(new Error('stopped')),
      );
      await expect(execute()).rejects.toThrow('stopped');
      expect(agent.act).not.toHaveBeenCalled();
      const next = setup();
      next.agent.act.mockImplementation(async () => {
        next.controller.abort(new Error('cancelled'));
        return 'done';
      });
      await expect(next.execute()).rejects.toThrow('cancelled');
    });
  });

  it('points syntax errors to the original block', async () => {
    await expect(
      run('type X = number;\nexport default () => {\n  const x: = 1\n}'),
    ).rejects.toThrow('midscene-playwright.ts:3:12\n|   const x: = 1');
  });

  it('maps nested async frames after TypeScript transformation', async () => {
    await expect(
      run(
        [
          'type X = number;',
          'async function check(x: X) {',
          '  await Promise.resolve();',
          '  throw new Error("failed");',
          '}',
          'export default async () => {',
          '  await check(1);',
          '};',
        ].join('\n'),
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('throw new Error("failed")'),
      stack: expect.stringMatching(
        /midscene-playwright\.ts:4:9[\s\S]*midscene-playwright\.ts:7:/,
      ),
    });
  });

  it('preserves script results and errors when the page cannot be captured', async () => {
    const execute = (script: string) =>
      node.execute(
        {
          interface: { underlyingPage: { context: () => ({}) } },
          async recordToReport() {
            throw new Error('Page closed');
          },
        },
        { script },
        { signal: new AbortController().signal },
      );
    await expect(execute('export default () => 42')).resolves.toMatchObject({
      data: 42,
    });
    await expect(
      execute('export default () => { throw new Error("script failure") }'),
    ).rejects.toThrow('script failure');
  });

  it('stops before executing an aborted script', async () => {
    const before = captures;
    await expect(
      run(
        'export default () => { throw new Error("unexpected") }',
        AbortSignal.abort(new Error('cancelled')),
      ),
    ).rejects.toThrow('cancelled');
    expect(captures).toBe(before);
  });

  it('requires a default exported function and rejects bare script bodies', async () => {
    await expect(
      run('const value = 2; export default () => value'),
    ).resolves.toMatchObject({ data: 2 });
    await expect(run('export default 42')).rejects.toThrow(
      'Playwright script must export a default function',
    );
    await expect(run('const value = 42')).rejects.toThrow(
      'Playwright script must export a default function',
    );
    await expect(run('return 42')).rejects.toThrow(
      'Playwright script must export a default function',
    );
    await expect(run('await Promise.resolve()')).rejects.toThrow(SyntaxError);
  });
});
