import { afterAll, beforeAll, describe, it, rs } from '@rstest/core';
import { useDeviceSite } from '../../../../scripts/e2e/use-site';
import {
  type IOSAgent,
  agentFromWebDriverAgent,
  checkIOSEnvironment,
} from '../../src';

const siteUrl = useDeviceSite();

rs.setConfig({
  testTimeout: 240 * 1000,
  hookTimeout: 240 * 1000, // Add hook timeout for beforeAll
});

describe('Headphone search', () => {
  let agent: IOSAgent;

  beforeAll(async () => {
    const envCheck = await checkIOSEnvironment();
    if (!envCheck.available) {
      throw new Error(`iOS environment check failed: ${envCheck.error}`);
    }
    agent = await agentFromWebDriverAgent({
      aiActionContext: 'Dismiss any browser startup popups.',
    });
    await agent.launch(siteUrl('search.html'));
    await agent.aiWaitFor('The Search input and Search button are visible');
  });

  afterAll(async () => {
    await agent?.destroy();
  });

  it(
    'search headphones',
    async () => {
      // 👀 type keywords, perform a search
      await agent.aiAct('type "Headphones" in search box, click search button');

      // 👀 wait for the loading
      await agent.aiWaitFor('there is at least one headphone item on page');

      // 👀 understand the page content, find the items
      const items = await agent.aiQuery(
        '{itemTitle: string, price: Number}[], find item in list and corresponding price',
      );
      console.log('headphones in stock', items);

      // 👀 assert by AI
      await agent.aiAssert(
        'There is a search filter or category section visible',
      );
    },
    720 * 1000,
  );
});
