import { expect } from '@playwright/test';
import { registerSite } from '../../../../../../scripts/e2e/site-server';
import { test } from './fixture';

const siteUrl = registerSite(test);

test.beforeEach(async ({ page }) => {
  await page.goto(siteUrl('shop.html'));
  await page.setViewportSize({ width: 1920, height: 1080 });
});

const CACHE_TIME_OUT = process.env.MIDSCENE_CACHE;

test('ai shop', async ({ aiInput, aiAssert, aiTap, agentForPage, page }) => {
  if (CACHE_TIME_OUT) {
    test.setTimeout(1000 * 1000);
  }
  // login
  const agent = await agentForPage(page);
  await aiInput('standard_user', 'in user name input');
  await aiInput('secret_sauce', 'in password input');
  await agent.aiTap('Login Button');

  // check the login success
  await aiAssert('the page title is "Swag Labs"');

  // add to cart
  await aiTap('"add to cart" for black t-shirt products');

  await aiTap('click right top cart icon', {
    deepLocate: true,
  });
  await expect(page.getByRole('heading', { name: 'Your Cart' })).toBeVisible();
  await expect(page.locator('article h3')).toHaveText([
    'Sauce Labs Bolt T-Shirt',
  ]);
});
