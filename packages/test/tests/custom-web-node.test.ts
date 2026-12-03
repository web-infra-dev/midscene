import { existsSync } from 'node:fs';
import { PlaywrightBrowserAgent } from '@midscene/web/playwright';
import { afterAll, afterEach, beforeAll, expect, it, rs } from '@rstest/core';
import { type Browser, chromium } from 'playwright';
import puppeteer from 'puppeteer';
import { completeTodo } from '../examples/custom-web-node/complete-todo';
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
    // Deterministic local DOM fixture; the runnable example uses official TodoMVC.
    await page.setContent(`<input class="new-todo" style="position:fixed;left:20px;top:20px;width:200px;height:40px">
      <ul class="todo-list" style="position:fixed;left:0;top:70px;margin:0;padding:0"></ul>
      <script>
        document.querySelector('input').addEventListener('keydown', event => {
          if (event.key !== 'Enter') return;
          const item = document.createElement('li');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox'; checkbox.className = 'toggle';
          checkbox.style.cssText = 'width:40px;height:40px;margin:0 10px';
          checkbox.onchange = () => item.classList.toggle('completed', checkbox.checked);
          const label = document.createElement('label'); label.textContent = event.target.value;
          item.append(checkbox, label); document.querySelector('ul').append(item);
          event.target.value = '';
        });
      </script>`);
    const agent = new PlaywrightBrowserAgent(context, page, {
      generateReport: false,
      modelConfig: {},
    });
    try {
      const fetch = rs.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            answers: {
              completion: {
                type: 'choice',
                choice: failure === 'decision' ? 'missing' : 'confirmed',
              },
            },
          }),
        ),
      );
      const snapshot = rs.spyOn(agent, '_createReportSource');
      const registry = new NodeRegistry(
        createAgentTestRunnerNodes([completeTodo], () => agent),
      );
      const result = await runCollectedCase(
        {
          caseId: 'todo',
          projectId: 'web',
          sourcePath: 'case.yaml',
          caseIndex: 0,
          definition: {
            name: 'Complete todo',
            steps: [
              {
                node: 'todo.complete',
                input: {
                  task: 'Review the Jev pull request',
                  x: 80,
                  y: 40,
                  toggleX: 30,
                  toggleY: 90,
                },
                meta: { continueOnError: false },
              },
            ],
          },
        },
        { resolveNode: registry.require.bind(registry) },
      );
      expect(await page.locator('.todo-list label').textContent()).toBe(
        'Review the Jev pull request',
      );
      expect(await page.locator('.toggle').isChecked()).toBe(true);
      expect(await page.locator('.todo-list li').getAttribute('class')).toBe(
        'completed',
      );
      expect(result.status).toBe(failure === 'none' ? 'success' : 'failed');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(result.steps[0].report?.traces?.length).toBeGreaterThan(0);
      expect(snapshot).toHaveBeenCalled();
      if (failure === 'none')
        expect(result.steps[0].output?.data).toMatchObject({
          answers: { completion: { choice: 'confirmed' } },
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
      completeTodo.execute(
        host,
        {
          task: 'Review the Jev pull request',
          x: 12,
          y: 34,
          toggleX: 56,
          toggleY: 78,
        },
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
        answers: { completion: { type: 'choice', choice: 'confirmed' } },
      }),
    ),
  );
  await completeTodo.execute(
    host,
    {
      task: 'Review the Jev pull request',
      x: 12,
      y: 34,
      toggleX: 56,
      toggleY: 78,
    },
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
  expect(host.callActionInActionSpace).toHaveBeenCalledTimes(4);
  expect(host.callActionInActionSpace).toHaveBeenNthCalledWith(
    2,
    'Input',
    { value: 'Review the Jev pull request' },
    controller.signal,
  );
  expect(host.callActionInActionSpace).toHaveBeenNthCalledWith(
    3,
    'KeyboardPress',
    { keyName: 'Enter' },
    controller.signal,
  );
  expect(host.recordToReport).toHaveBeenCalledWith(
    'Jev TodoMVC completion decision',
    {
      content: expect.stringContaining('confirmed'),
      screenshots: [{ base64: image }],
    },
  );
});
