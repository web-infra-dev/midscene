import { getBridgePageInCliSide } from '@/bridge-mode/agent-cli-side';
import { expect, it } from '@rstest/core';
it('can destroy the CLI page before an extension connects', async () => {
  const page = getBridgePageInCliSide({ port: 19761 });
  expect(page).toBeDefined();
  await page.destroy();
});
