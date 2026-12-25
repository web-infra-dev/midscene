import { playwrightNode } from '@/playwright/test-runner/script';
import { expect } from '@playwright/test';
import { test } from './fixture';

for (const strategy of ['script-only', 'ai-only', 'auto-fallback'] as const) {
  test(`Playwright ${strategy} saves exactly one mug once`, async ({
    agentForPage,
    page,
  }) => {
    await page.setContent(`
    <style>body { padding: 100px } body, button { font: 24px sans-serif }
      button { padding: 16px; margin-right: 24px }</style>
    <h1>Shopping cart</h1>
    <p>Mugs in cart: <span id="count">0</span></p>
    <button id="add" onclick="count.textContent++">Add one mug</button>
    <button id="save" data-clicks="0" onclick="this.dataset.clicks++; result.textContent = 'Saved ' + count.textContent + ' mug(s)'">Save cart</button>
    <p id="result"></p>
  `);
    const agent = await agentForPage(page);
    const result = await playwrightNode.execute(
      agent,
      {
        intent: 'Set the cart quantity to one mug and save the cart.',
        strategy,
        script: `
        export default async ({ page }) => {
          await page.locator('#add').click()
          await page.locator('${strategy === 'auto-fallback' ? '#old-save' : '#save'}').click({ timeout: 300 })
        }
      `,
      },
      { signal: AbortSignal.timeout(90_000) },
    );
    if (strategy === 'auto-fallback')
      expect(result?.summary).toContain('AI fallback succeeded');
    if (strategy === 'ai-only')
      expect(result?.summary).toContain('AI intent succeeded');
    await expect(page.locator('#save')).toHaveAttribute('data-clicks', '1');
    await expect(page.locator('#count')).toHaveText('1');
    await expect(page.locator('#result')).toHaveText('Saved 1 mug(s)');
  });
}

test('does not trigger AI fallback on Playwright assertion failures', async ({
  page,
}) => {
  await page.setContent('<p id="status">Pending</p>');
  let calls = 0;
  const agent = {
    interface: { underlyingPage: page },
    async act() {
      calls++;
    },
  };
  await expect(
    playwrightNode.execute(
      agent,
      {
        intent: 'Verify status is Saved',
        strategy: 'auto-fallback',
        script:
          "export default async ({ page, expect }) => { await expect(page.locator('#status')).toHaveText('Saved', { timeout: 300 }); }",
      },
      { signal: AbortSignal.timeout(10_000) },
    ),
  ).rejects.toThrow('Saved');
  expect(calls).toBe(0);
});
