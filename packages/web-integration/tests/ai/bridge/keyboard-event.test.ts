import {
  AgentOverChromeBridge,
  getBridgePageInCliSide,
} from '@/bridge-mode/agent-cli-side';
import { describe, expect, it, rs } from '@rstest/core';
import { useDeviceSite } from '../../../../../scripts/e2e/use-site';

const siteUrl = useDeviceSite();

rs.setConfig({
  testTimeout: 3 * 60 * 1000,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const describeIf = process.env.BRIDGE_MODE ? describe : describe.skip;

describeIf(
  'keyboard event in bridge mode',
  {
    timeout: 3 * 60 * 10,
  },
  () => {
    it('page in cli side scroll down', async () => {
      const agent = new AgentOverChromeBridge();
      await agent.connectNewTabWithUrl(siteUrl('search.html'));

      await agent.aiAct('type "midscene" and hit Enter and scroll down');
      // sleep 3s
      await sleep(3000);

      await agent.destroy();
    });

    it('page in cli side select all text', async () => {
      const agent = new AgentOverChromeBridge();
      await agent.connectNewTabWithUrl(siteUrl('search.html'));

      await agent.aiAct('type "Midscene" and hit Enter and select all text');
      // sleep 3s
      await sleep(3000);

      await agent.destroy();
    });
  },
);
