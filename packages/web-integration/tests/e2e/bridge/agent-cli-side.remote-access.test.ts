import {
  AgentOverChromeBridge,
  getBridgePageInCliSide,
} from '@/bridge-mode/agent-cli-side';
import { expect, it } from '@rstest/core';

import { useDeviceSite } from '../../../../../scripts/e2e/use-site';

const siteUrl = useDeviceSite();

// Requires the companion extension to connect to the selected endpoint.
it.each([
  { name: 'default loopback', options: {} },
  { name: 'remote access', options: { allowRemoteAccess: true } },
  { name: 'custom port', options: { allowRemoteAccess: true, port: 8080 } },
])('opens a tab via the bridge with $name', async ({ options }) => {
  const agent = new AgentOverChromeBridge(options);
  try {
    const url = siteUrl('example.html');
    await agent.connectNewTabWithUrl(url);
    expect(await agent.getBrowserTabList()).toEqual(
      expect.arrayContaining([expect.objectContaining({ url })]),
    );
  } finally {
    await agent.destroy();
  }
});

it('opens a tab directly through the CLI page', async () => {
  const page = getBridgePageInCliSide();
  try {
    const url = siteUrl('search.html');
    await page.connectNewTabWithUrl(url);
    expect(await page.getBrowserTabList()).toEqual(
      expect.arrayContaining([expect.objectContaining({ url })]),
    );
  } finally {
    await page.destroy();
  }
});
