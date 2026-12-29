import { AgentOverChromeBridge } from '@/bridge-mode/agent-cli-side';
import { sleep } from '@midscene/core/utils';
import { describe, it, rs } from '@rstest/core';
import { useDeviceSite } from '../../../../../scripts/e2e/use-site';

const siteUrl = useDeviceSite();

rs.setConfig({
  testTimeout: 300 * 1000,
});

const describeIf = process.env.BRIDGE_MODE ? describe : describe.skip;

describeIf('open new tab in bridge mode', () => {
  it(
    'open new tab',
    {
      timeout: 3 * 60 * 1000,
    },
    async () => {
      const agent = new AgentOverChromeBridge();
      await agent.connectNewTabWithUrl(siteUrl('search.html'));

      await agent.aiAct('search "midscene github" and open the first result');

      // sleep 3s
      await sleep(5000);

      await agent.aiAssert('the page is "midscene github"');

      await agent.destroy();
    },
  );
});
