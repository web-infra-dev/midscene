import { PuppeteerAgent } from '@/puppeteer';
import { describe, expect, it } from '@rstest/core';
import { useSite } from '../../../../../../scripts/e2e/use-site';
import {
  DEFAULT_TEST_TIMEOUT,
  createTestContext,
  getFixturePath,
} from './test-utils';
import { launchPage } from './utils';

const siteUrl = useSite();

describe(
  'Miscellaneous Tests',
  () => {
    const ctx = createTestContext();

    it('error in beforeInvokeAction', async () => {
      const { originPage, reset } = await launchPage(siteUrl('shop.html'));
      ctx.resetFn = reset;
      ctx.agent = new PuppeteerAgent(originPage, {
        beforeInvokeAction: () => {
          throw new Error('this is an error in beforeInvokeAction');
        },
      });

      await expect(async () => {
        // A planner can retry the action and paraphrase the hook error.
        await ctx.agent!.aiInput('the username field', {
          value: 'standard_user',
        });
      }).rejects.toThrow('this is an error in beforeInvokeAction');
    });

    it('extract the Github service status', async () => {
      const { originPage, reset } = await launchPage(siteUrl('status.html'));
      ctx.resetFn = reset;
      ctx.agent = new PuppeteerAgent(originPage);

      const result = await ctx.agent.aiQuery(
        'this is a service status page. Extract all status data as a JSON object keyed by service name with string status values',
      );
      expect(result).toMatchObject({ Issues: 'Operational' });

      await ctx.agent.aiAssert(
        'There is no food delivery service listed on this status page',
      );
    });

    it('find widgets in component demo', async () => {
      const { originPage, reset } = await launchPage(siteUrl('widgets.html'));
      ctx.resetFn = reset;
      ctx.agent = new PuppeteerAgent(originPage);

      await ctx.agent.aiAct(
        'Click the password input in the demo section on page, type "abc"',
      );

      await ctx.agent.aiAct(
        'click the "icon" on the categories on the left, sleep 5s, in the newly loaded page, type "pause" in the icon search box(it shows "search icon here")',
      );

      const names = await ctx.agent.aiQuery<string[]>(
        'find all component names in the page, return in string[]',
      );

      expect(names.length).toBeGreaterThan(5);
    });

    it('native <select /> element', async () => {
      const htmlPath = getFixturePath('select.html');
      const { originPage, reset } = await launchPage(`file://${htmlPath}`);
      ctx.resetFn = reset;
      ctx.agent = new PuppeteerAgent(originPage, {
        forceChromeSelectRendering: true,
      });
      await ctx.agent.aiAct(
        'select the "fruit" element, select the "apple" option, sleep 2s, refresh, select the same option again. Assert: the "Current selection: Apple" text is visible. If you find it failed to select after several attempts, do not retry, it is an fatal error',
      );
    });

    it('input xss content', async () => {
      const htmlPath = getFixturePath('input-test.html');
      const { originPage, reset } = await launchPage(`file://${htmlPath}`);
      ctx.agent = new PuppeteerAgent(originPage);
      await ctx.agent.aiInput(
        '<html>hello world</html><script>alert("xss")</script><button>click me</button>',
        'the search input box',
      );
      await reset();

      const reportFile = ctx.agent.reportFile;
      const reportPage = await launchPage(`file://${reportFile}`);
      const reportAgent = new PuppeteerAgent(reportPage.originPage);
      await reportAgent.aiAssert('there is a sidebar in the page');
      ctx.resetFn = reportPage.reset;
    });
  },
  DEFAULT_TEST_TIMEOUT,
);
