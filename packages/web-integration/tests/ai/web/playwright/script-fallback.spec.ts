import { playwrightNode } from '@/playwright/test-runner/script';
import { type Page, expect } from '@playwright/test';
import { test } from './fixture';

test('Playwright fallback completes a partial edit without repeating it', async ({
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
      aiFallback: true,
      script: `
        await page.locator('#add').click()
        await page.locator('#old-save').click({ timeout: 300 })
      `,
    },
    { signal: AbortSignal.timeout(90_000) },
  );
  expect(result?.summary).toContain('AI fallback succeeded');
  await expect(page.locator('#save')).toHaveAttribute('data-clicks', '1');
  await expect(page.locator('#count')).toHaveText('1');
  await expect(page.locator('#result')).toHaveText('Saved 1 mug(s)');
});

async function expectOriginalTimeout(page: Page, script: string) {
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
        intent: 'Save the cart',
        aiFallback: true,
        script,
      },
      { signal: AbortSignal.timeout(10_000) },
    ),
  ).rejects.toThrow('Timeout');
  expect(calls).toBe(0);
}

test('does not repeat an already dispatched click after a navigation timeout', async ({
  page,
}) => {
  let requests = 0;
  await page.route('https://cart.test/save', () => {
    requests++;
    // Keep the navigation pending until Playwright times out.
  });
  await page.setContent('<a href="https://cart.test/save">Save</a>');
  await expectOriginalTimeout(
    page,
    "await page.locator('a').click({ timeout: 1500 })",
  );
  expect(requests).toBe(1);
});

test('does not recover on the original page when another tab failed', async ({
  page,
}) => {
  await expectOriginalTimeout(
    page,
    `
    const other = await context.newPage()
    await other.locator('#save').click({ timeout: 250 })
  `,
  );
});
