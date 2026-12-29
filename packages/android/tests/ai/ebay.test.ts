import { sleep } from '@midscene/core/utils';
import { afterAll, beforeAll, describe, it, rs } from '@rstest/core';
import { AndroidAgent, AndroidDevice, getConnectedDevices } from '../../src';
import { useAndroidSite } from './fixture-site';

const siteUrl = useAndroidSite();

rs.setConfig({
  testTimeout: 240 * 1000,
});

describe('Headphone search', () => {
  let agent: AndroidAgent;

  beforeAll(async () => {
    const devices = await getConnectedDevices();
    const page = new AndroidDevice(devices[0].udid);
    agent = new AndroidAgent(page, {
      aiActionContext:
        'If any location, permission, user agreement, etc. popup, click agree. If login page pops up, close it.',
    });
    const adb = await page.connect();
    const pageUrl = await siteUrl(adb, 'search.html');
    await page.launch(pageUrl);
    await sleep(3000);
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
      // or you may use a plain sleep:
      // await sleep(5000);

      // 👀 understand the page content, find the items
      const items = await agent.aiQuery(
        '{itemTitle: string, price: Number}[], find item in list and corresponding price',
      );
      console.log('headphones in stock', items);

      // 👀 assert by AI
      await agent.aiAssert('There is a category filter on the left');
    },
    720 * 1000,
  );
});
