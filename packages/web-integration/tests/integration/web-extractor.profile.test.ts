import { commonContextParser } from '@midscene/core/agent';
import { it } from '@rstest/core';
import { launchPage } from '../ai/web/puppeteer/utils';

it.skipIf(!process.env.MIDSCENE_PROFILE_URL)(
  'profiles extraction on an external page',
  async () => {
    const { page, reset } = await launchPage(process.env.MIDSCENE_PROFILE_URL!);
    try {
      const start = performance.now();
      await commonContextParser(page, {});
      console.log('commonContextParser (ms)', performance.now() - start);
    } finally {
      await reset();
    }
  },
);
