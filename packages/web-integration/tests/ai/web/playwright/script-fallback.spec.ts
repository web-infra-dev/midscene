import { playwrightNode } from '@/playwright/test-runner/script';
import { expect } from '@playwright/test';
import { test } from './fixture';

for (const mode of ['script', 'intent', 'auto'] as const) {
  test(`Playwright ${mode} saves exactly one mug once`, async ({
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
        mode,
        script: `
        export default async ({ page }) => {
          await page.locator('#add').click()
          await page.locator('${mode === 'auto' ? '#old-save' : '#save'}').click({ timeout: 300 })
        }
      `,
      },
      { signal: AbortSignal.timeout(90_000) },
    );
    if (mode === 'auto')
      expect(result?.summary).toContain('AI fallback succeeded');
    if (mode === 'intent')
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
        mode: 'auto',
        script:
          "export default async ({ page, expect }) => { await expect(page.locator('#status')).toHaveText('Saved', { timeout: 300 }); }",
      },
      { signal: AbortSignal.timeout(10_000) },
    ),
  ).rejects.toThrow('Saved');
  expect(calls).toBe(0);
});
