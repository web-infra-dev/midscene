import {
  AgentOverChromeBridge,
  getBridgePageInCliSide,
} from '@/bridge-mode/agent-cli-side';
import { expect, it } from '@rstest/core';

// Requires the companion extension to connect to the selected endpoint.
it.each([
  { name: 'default loopback', options: {} },
  { name: 'remote access', options: { allowRemoteAccess: true } },
  { name: 'custom port', options: { allowRemoteAccess: true, port: 8080 } },
])('opens a tab via the bridge with $name', async ({ options }) => {
  const agent = new AgentOverChromeBridge(options);
  try {
    await agent.connectNewTabWithUrl('https://www.example.com');
    expect(await agent.getBrowserTabList()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: expect.stringMatching(/^https:\/\/www\.example\.com\//),
        }),
      ]),
    );
  } finally {
    await agent.destroy();
  }
});

it('opens a tab directly through the CLI page', async () => {
  const page = getBridgePageInCliSide();
  try {
    await page.connectNewTabWithUrl('https://www.baidu.com');
    expect(await page.getBrowserTabList()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: expect.stringContaining('baidu.com') }),
      ]),
    );
  } finally {
    await page.destroy();
  }
});
