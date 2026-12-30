import { existsSync } from 'node:fs';
import { PlaywrightBrowserAgent } from '@midscene/web/playwright';
import { afterAll, afterEach, beforeAll, expect, it, rs } from '@rstest/core';
import { type Browser, chromium } from 'playwright';
import puppeteer from 'puppeteer';
import { completeTodo } from '../../examples/custom-web-node/complete-todo';
import { verifyTodo } from '../../examples/custom-web-node/verify-todo';
import { NodeRegistry } from '../../src';
import { runCollectedCase } from '../../src/engine/run-collected-case';
import { createAgentTestRunnerNodes } from '../../src/midscene';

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
afterEach(() => {
  rs.restoreAllMocks();
});
afterAll(async () => {
  await browser?.close();
  names.forEach((name, index) => {
    if (saved[index] === undefined) delete process.env[name];
    else process.env[name] = saved[index];
  });
});

it.each([
  { failure: 'none', width: 1280 },
  { failure: 'none', width: 800 },
  { failure: 'none', width: 390 },
  { failure: 'decision', width: 800 },
])(
  'keeps custom ActionSpace/Jev calls in the native Node lifecycle (scenario: %o)',
  async ({ failure, width }) => {
    const context = await browser.newContext({
      viewport: { width, height: 720 },
    });
    const page = await context.newPage();
    // Deterministic local DOM fixture; the runnable example uses official TodoMVC.
    await page.setContent(`<input class="new-todo" style="position:fixed;left:20vw;top:20px;width:60vw;height:40px">
      <ul class="todo-list" style="position:fixed;left:20vw;top:70px;margin:0;padding:0"></ul>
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
        createAgentTestRunnerNodes([completeTodo, verifyTodo], () => agent),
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
                  task: 'Review "Jev"\'s pull request',
                },
                meta: { continueOnError: false },
              },
              {
                node: 'todo.verifyCompleted',
                input: { task: 'Review "Jev"\'s pull request' },
                meta: { continueOnError: false },
              },
            ],
          },
        },
        { resolveNode: registry.require.bind(registry) },
      );
      expect(await page.locator('.todo-list label').textContent()).toBe(
        'Review "Jev"\'s pull request',
      );
      expect(await page.locator('.toggle').isChecked()).toBe(true);
      expect(await page.locator('.todo-list li').getAttribute('class')).toBe(
        'completed',
      );
      expect(result.status).toBe(failure === 'none' ? 'success' : 'failed');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(result.steps[0].report?.traces?.length).toBeGreaterThan(0);
      expect(result.steps[0].status).toBe('success');
      expect(result.steps[1].report?.traces?.length).toBeGreaterThan(0);
      expect(snapshot).toHaveBeenCalled();
      if (failure === 'none')
        expect(result.steps[1].output?.data).toMatchObject({
          answers: { completion: { choice: 'confirmed' } },
        });
      if (failure === 'decision')
        expect(result.steps[1].error?.message).toContain('Jev did not confirm');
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
        signal.throwIfAborted();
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
          task: 'Review "Jev"\'s pull request',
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
  await verifyTodo.execute(
    host,
    {
      task: 'Review "Jev"\'s pull request',
    },
    {
      signal: controller.signal,
    },
  );
  expect(host.callActionInActionSpace).not.toHaveBeenCalled();
  expect(host.recordToReport).toHaveBeenCalledWith(
    'Jev TodoMVC completion decision',
    {
      content: expect.stringContaining('confirmed'),
      screenshots: [{ base64: image }],
    },
  );
});

it('does not return success when cancelled during report recording', async () => {
  const controller = new AbortController();
  const failure = new Error('cancelled during recording');
  const host = {
    interface: { screenshotBase64: async () => 'data:image/png;base64,AQ==' },
    recordToReport: async () => {
      controller.abort(failure);
    },
  };
  rs.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: { completion: { type: 'choice', choice: 'confirmed' } },
      }),
    ),
  );
  await expect(
    verifyTodo.execute(
      host,
      { task: 'Review PR' },
      {
        signal: controller.signal,
      },
    ),
  ).rejects.toBe(failure);
});

it('runs the operation Node without Jev configuration or a decision request', async () => {
  const config = names.map((name) => process.env[name]);
  const signal = new AbortController().signal;
  const host = {
    callActionInActionSpace: rs.fn(async (_action: string) => undefined),
  };
  const fetch = rs.spyOn(globalThis, 'fetch');
  try {
    names.forEach((name) => {
      delete process.env[name];
    });
    await completeTodo.execute(host, { task: 'Review PR' }, { signal });
    expect(
      host.callActionInActionSpace.mock.calls.map((call) => call[0]),
    ).toEqual(['Tap', 'Input', 'KeyboardPress', 'Tap']);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    names.forEach((name, index) => {
      if (config[index] === undefined) delete process.env[name];
      else process.env[name] = config[index];
    });
  }
});

it.each([false, true])(
  'records HTTP 503 evidence and preserves the request error (report fails: %s)',
  async (reportFails) => {
    const image = 'data:image/png;base64,AQ==';
    const host = {
      interface: { screenshotBase64: rs.fn(async () => image) },
      recordErrorToReport: rs.fn(
        async (
          _title: string,
          _options: {
            error: unknown;
            content?: string;
            screenshotBase64?: string;
          },
        ) => {
          if (reportFails) throw new Error('report write failed');
        },
      ),
      recordToReport: rs.fn(),
    };
    rs.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('unavailable', { status: 503 }),
    );
    let failure: unknown;
    try {
      await verifyTodo.execute(
        host,
        { task: 'Review PR' },
        { signal: new AbortController().signal },
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ status: 503 });
    expect(host.recordErrorToReport).toHaveBeenCalledWith(
      'Jev TodoMVC verification failed',
      {
        error: failure,
        content: JSON.stringify({ task: 'Review PR' }),
        screenshotBase64: image,
      },
    );
    expect(host.recordToReport).not.toHaveBeenCalled();
    expect(host.interface.screenshotBase64).toHaveBeenCalledTimes(1);
  },
);
