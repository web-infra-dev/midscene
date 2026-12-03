import { existsSync } from 'node:fs';
import { PlaywrightBrowserAgent } from '@midscene/web/playwright';
import { afterAll, afterEach, beforeAll, expect, it, rs } from '@rstest/core';
import { type Browser, chromium } from 'playwright';
import puppeteer from 'puppeteer';
import { saveDraft } from '../examples/custom-web-node/save-draft';
import { NodeRegistry } from '../src';
import { runCollectedCase } from '../src/engine/run-collected-case';
import { createAgentTestRunnerNodes } from '../src/midscene';

let browser: Browser;
const names = [
  'MIDSCENE_JEV_MODEL_NAME',
  'MIDSCENE_JEV_MODEL_BASE_URL',
  'MIDSCENE_JEV_MODEL_API_KEY',
];
let saved: (string | undefined)[];
beforeAll(async () => {
  saved = names.map((name) => process.env[name]);
  process.env.MIDSCENE_JEV_MODEL_NAME = 'jev-fixture';
  process.env.MIDSCENE_JEV_MODEL_BASE_URL = 'https://openrouter.ai/api/v1';
  process.env.MIDSCENE_JEV_MODEL_API_KEY = 'fixture';
  browser = await chromium.launch({
    // CI installs Puppeteer Chrome; local contributors may use Playwright Chromium.
    executablePath: existsSync(puppeteer.executablePath())
      ? puppeteer.executablePath()
      : undefined,
    args: ['--no-sandbox'],
  });
});
afterEach(() => rs.restoreAllMocks());
afterAll(async () => {
  await browser?.close();
  names.forEach((name, index) => {
    if (saved[index] === undefined) delete process.env[name];
    else process.env[name] = saved[index];
  });
});

it.each(['none', 'decision'] as const)(
  'keeps custom ActionSpace/Jev calls in the native Node lifecycle (failure: %s)',
  async (failure) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent(
      '<button style="position:fixed;left:20px;top:20px;width:120px;height:40px" onclick="document.querySelector(\'output\').textContent=\'Draft saved\'">Save draft</button><output></output>',
    );
    const agent = new PlaywrightBrowserAgent(context, page, {
      generateReport: false,
      modelConfig: {},
    });
    try {
      const fetch = rs.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            answers: {
              receipt: {
                type: 'choice',
                choice: failure === 'decision' ? 'missing' : 'confirmed',
              },
            },
          }),
        ),
      );
      const snapshot = rs.spyOn(agent, '_createReportSource');
      const registry = new NodeRegistry(
        createAgentTestRunnerNodes([saveDraft], () => agent),
      );
      const result = await runCollectedCase(
        {
          caseId: 'draft',
          projectId: 'web',
          sourcePath: 'case.yaml',
          caseIndex: 0,
          definition: {
            name: 'Save draft',
            steps: [
              {
                node: 'draft.save',
                input: { receipt: 'Draft saved', x: 80, y: 40 },
                meta: { continueOnError: false },
              },
            ],
          },
        },
        { resolveNode: registry.require.bind(registry) },
      );
      expect(await page.locator('output').textContent()).toBe('Draft saved');
      expect(result.status).toBe(failure === 'none' ? 'success' : 'failed');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(result.steps[0].report?.traces?.length).toBeGreaterThan(0);
      expect(snapshot).toHaveBeenCalled();
      if (failure === 'none')
        expect(result.steps[0].output?.data).toMatchObject({
          answers: { receipt: { choice: 'confirmed' } },
        });
      if (failure === 'decision')
        expect(result.steps[0].error?.message).toContain('Jev did not confirm');
    } finally {
      await agent.destroy();
      await context.close();
    }
  },
  30_000,
);

// No activePage or browser API is provided: the business Node only uses Agent APIs.
it.each(['action failure', 'cancel before action', 'cancel after action'])(
  'preserves errors and cancellation without making a Jev request: %s',
  async (scenario) => {
    const controller = new AbortController();
    const error = new Error(scenario);
    const host = {
      callActionInActionSpace: rs.fn(async (_type, _params, signal) => {
        expect(signal).toBe(controller.signal);
        if (scenario === 'action failure') throw error;
        controller.abort(error);
      }),
      interface: { screenshotBase64: rs.fn() },
      recordToReport: rs.fn(),
    };
    const fetch = rs.spyOn(globalThis, 'fetch');
    if (scenario === 'cancel before action') controller.abort(error);
    await expect(
      saveDraft.execute(
        host,
        { receipt: 'Saved', x: 12, y: 34 },
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toBe(error);
    expect(host.callActionInActionSpace).toHaveBeenCalledTimes(
      scenario === 'cancel before action' ? 0 : 1,
    );
    expect(host.interface.screenshotBase64).not.toHaveBeenCalled();
    expect(host.recordToReport).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('records the exact decision image and answer through the platform-neutral interface', async () => {
  const controller = new AbortController();
  const image = 'data:image/png;base64,AQ==';
  const host = {
    callActionInActionSpace: rs.fn(async () => undefined),
    interface: { screenshotBase64: rs.fn(async () => image) },
    recordToReport: rs.fn(async () => undefined),
  };
  rs.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: { receipt: { type: 'choice', choice: 'confirmed' } },
      }),
    ),
  );
  await saveDraft.execute(
    host,
    { receipt: 'Saved', x: 12, y: 34 },
    {
      signal: controller.signal,
    },
  );
  expect(host.callActionInActionSpace).toHaveBeenCalledWith(
    'Tap',
    {
      locate: { locatedPixelResult: { center: [12, 34] }, cacheable: false },
    },
    controller.signal,
  );
  expect(host.recordToReport).toHaveBeenCalledWith('Jev receipt decision', {
    content: expect.stringContaining('confirmed'),
    screenshots: [{ base64: image }],
  });
});
