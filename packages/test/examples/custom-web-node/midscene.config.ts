import { defineFileSetup, defineTestProject } from '@midscene/test/config';
import { createAgentTestRunnerNodes } from '@midscene/test/midscene';
import { PlaywrightBrowserAgent } from '@midscene/web/playwright';
import { chromium } from 'playwright';
import { saveDraft } from './save-draft';

type Context = { agent: PlaywrightBrowserAgent };

const fileSetup = defineFileSetup<Context, undefined>({
  name: 'web',
  async setup({ onTeardown }) {
    const browser = await chromium.launch();
    onTeardown(() => browser.close());
    const browserContext = await browser.newContext();
    const page = await browserContext.newPage();
    await page.setContent(
      '<button style="position:fixed;left:20px;top:20px;width:120px;height:40px" onclick="document.querySelector(\'output\').textContent=\'Draft saved\'">Save draft</button><output></output>',
    );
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
    [saveDraft],
    ({ context }) => context.agent,
  ),
});
