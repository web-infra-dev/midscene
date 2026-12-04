import { createJevClient } from '@midscene/core/ai-model';
import { defineFileSetup, defineTestProject } from '@midscene/test/config';
import { createAgentTestRunnerNodes } from '@midscene/test/midscene';
import { PlaywrightBrowserAgent } from '@midscene/web/playwright';
import { chromium } from 'playwright';
import { completeTodo } from './complete-todo';
import { verifyTodo } from './verify-todo';

type Context = { agent: PlaywrightBrowserAgent };

const fileSetup = defineFileSetup<Context, undefined>({
  name: 'web',
  async setup({ onTeardown }) {
    // This workflow includes Jev verification: fail before any browser actions.
    createJevClient();
    const browser = await chromium.launch();
    onTeardown(() => browser.close());
    const browserContext = await browser.newContext();
    const page = await browserContext.newPage();
    await page.goto('https://todomvc.com/examples/react/dist/');
    await page.locator('.new-todo').waitFor({ state: 'visible' });
    const agent = new PlaywrightBrowserAgent(browserContext, page, {
      generateReport: false,
    });
    onTeardown(() => agent.destroy());
    return { agent };
  },
});
export default defineTestProject({
  fileSetup,
  // The existing adapter tracks Agent traces, cancellation and resource lifetime.
  nodes: createAgentTestRunnerNodes<Context>(
    [completeTodo, verifyTodo],
    ({ context }) => context.agent,
  ),
});
