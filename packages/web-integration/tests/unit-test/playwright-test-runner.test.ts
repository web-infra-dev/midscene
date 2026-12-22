import {
  gotoUrlInputSchema as puppeteerGotoUrlInputSchema,
  setCookiesInputSchema as puppeteerSetCookiesInputSchema,
} from '@/puppeteer/test-runner';
import { describe, expect, it } from '@rstest/core';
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
      { intent: 'Check the title' },
      { intent: '  ', file: 'check.ts' },
      { intent: 123, script: 'return 1' },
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
