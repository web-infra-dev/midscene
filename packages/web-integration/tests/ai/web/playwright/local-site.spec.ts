import { expect, test } from '@playwright/test';
import { registerSite } from '../../../../../../scripts/e2e/site-server';

const siteUrl = registerSite(test);

// Verify the shared pages independently of model availability. Catch redirects,
// linked assets and popups that would silently reintroduce a live dependency.
test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    expect(new URL(route.request().url()).origin).toBe(
      new URL(siteUrl('')).origin,
    );
    return route.continue();
  });
});

test('todo supports hover deletion, completion and filtering', async ({
  page,
}) => {
  await page.goto(siteUrl('todo-mvc.html'));
  const input = page.locator('.new-todo');
  for (const task of ['Read', 'Write', 'Review']) {
    await input.fill(task);
    await input.press('Enter');
  }
  const rows = page.locator('.todo-list li');
  await rows.nth(1).hover();
  await rows.nth(1).getByRole('button').click();
  await rows.last().getByRole('checkbox').check();
  await expect(page.getByText('1 item left')).toBeVisible();
  await page.getByText('Completed', { exact: true }).click();
  await expect(rows.locator('label')).toHaveText(['Review']);
});

test('shop serves the full catalog and calculates the cart from selected items', async ({
  page,
}) => {
  await page.goto(siteUrl('inventory.html'));
  await expect(page).toHaveURL(siteUrl('shop.html'), { timeout: 2000 });
  await page.getByPlaceholder('Username').fill('standard_user');
  const password = page.getByPlaceholder('Password');
  await password.fill('incorrect');
  await page.getByText('Login').click();
  await expect(page.locator('output')).toContainText('Invalid');
  await password.fill('secret_sauce');
  await page.getByText('Login').click();
  await expect(page).toHaveURL(siteUrl('inventory.html'));
  await page.reload();
  await expect(page.locator('article')).toHaveCount(6);
  await expect(
    page.getByText('Sauce Labs Fleece Jacket').locator('..'),
  ).toContainText('49.99');
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.images).every((image) => image.naturalWidth > 0),
      ),
    )
    .toBe(true);
  await page.locator('article button').first().click();
  await page.locator('article button').nth(1).click();
  await page.locator('#cart').click();
  await expect(page.locator('main')).toContainText('Total: $39.98');
  await page.getByText('Remove').first().click();
  await expect(page.locator('main')).toContainText('Total: $9.99');
});

test('search, popup and image prompt navigation stay local', async ({
  page,
}) => {
  await page.goto(siteUrl('search.html'));
  for (const query of [
    'Headphones',
    'San Jose tomorrow weather temperature',
    'midscene github',
  ]) {
    await page.getByRole('searchbox').fill(query);
    await page.getByRole('searchbox').press('Enter');
    if (query === 'Headphones')
      await expect(page.locator('article')).toHaveCount(10);
    else if (query.includes('weather'))
      await expect(page.locator('main')).toContainText('19°C');
  }
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Midscene GitHub' }).click();
  const popup = await opened;
  await expect(popup).toHaveURL(siteUrl('repo.html'));
  await popup.getByRole('img').click();
  await expect(popup).toHaveURL(siteUrl('home.html'));
});

test('cookie endpoint echoes the browser cookie', async ({ context, page }) => {
  const url = siteUrl('cookies');
  await context.addCookies([{ url, name: 'midscene_foo', value: 'bar' }]);
  await page.goto(url);
  await expect(page.locator('body')).toContainText('midscene_foo=bar');
});
