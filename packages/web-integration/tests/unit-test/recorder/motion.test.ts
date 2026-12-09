import { afterEach, expect, it } from '@rstest/core';
import { type Browser, type Page, chromium } from 'playwright';
import { domProbeSource } from '../../../src/recorder/probe';
import { createProbeMotion } from '../../../src/recorder/probe-motion';
import { createProbeTargets } from '../../../src/recorder/probe-targets';
import type { TraceEvent } from '../../../src/recorder/trace';

let browser: Browser;
afterEach(async () => {
  await browser?.close();
});

async function pageWithScroll(nested: boolean) {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.setContent(
    nested
      ? '<div id="scroller" tabindex="0" style="height:300px;width:500px;overflow:auto"><div style="height:3000px;width:3000px">Content</div></div>'
      : '<div style="height:3000px;width:3000px">Content</div>',
  );
  return page;
}

async function install(page: Page) {
  const events: TraceEvent[] = [];
  await page.exposeBinding('__motionSend', (_, batch) => events.push(...batch));
  await page.evaluate(
    domProbeSource({
      binding: '__motionSend',
      key: '__motionProbe',
      budgetMs: 8,
      dwellMs: 300,
      scrollSettleMs: 150,
      effectWindowMs: 500,
    }),
  );
  return events;
}

async function position(page: Page, nested: boolean, y: number) {
  await page.evaluate(
    ({ nested, y }) => {
      if (nested) document.querySelector('#scroller')!.scrollTop = y;
      else window.scrollTo(0, y);
    },
    { nested, y },
  );
  // Let the setup's scroll event settle before installing the probe or starting input.
  await page.waitForTimeout(250);
}

it.each([false, true])(
  'records an upward wheel from a nonzero initial position (nested=%s)',
  async (nested) => {
    const page = await pageWithScroll(nested);
    await position(page, nested, 1000);
    const events = await install(page);
    await page.mouse.move(100, 100);
    await page.mouse.wheel(0, -200);
    await expect
      .poll(() => events.filter((e) => e.type === 'scroll').length)
      .toBe(1);
    const scroll = events.find((e) => e.type === 'scroll')!;
    expect(scroll).toMatchObject({ from: [0, 1000], to: [0, 800] });
  },
);

it('uses the updated baseline after programmatic scrolling without recording it as user input', async () => {
  const page = await pageWithScroll(true);
  const events = await install(page);
  await position(page, true, 1000);
  expect(events.filter((e) => e.type === 'scroll')).toHaveLength(0);
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, -200);
  await expect
    .poll(() => events.filter((e) => e.type === 'scroll').length)
    .toBe(1);
  expect(events.find((e) => e.type === 'scroll')).toMatchObject({
    from: [0, 1000],
    to: [0, 800],
  });
});

it('keeps the first position across a continuous wheel gesture', async () => {
  const page = await pageWithScroll(true);
  await position(page, true, 1000);
  const events = await install(page);
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(
    () => document.querySelector('#scroller')!.scrollTop === 900,
  );
  await page.mouse.wheel(0, -100);
  await expect
    .poll(() => events.filter((e) => e.type === 'scroll').length)
    .toBe(1);
  expect(events.find((e) => e.type === 'scroll')).toMatchObject({
    from: [0, 1000],
    to: [0, 800],
  });
});

it('leaves the origin absent when the scrolling container had no observed baseline', async () => {
  const page = await pageWithScroll(true);
  await position(page, true, 1000);
  const events = await page.evaluate<
    Array<{ from?: number[]; to: number[] }>
  >(`new Promise(resolve => {
    const targets = (${createProbeTargets.toString()})({budgetMs: 100}, 'test');
    const controller = new AbortController();
    const motion = (${createProbeMotion.toString()})({dwellMs: 300, scrollSettleMs: 20}, targets, {
      now: () => performance.now(), nextId: () => 'event',
      push: event => { controller.abort(); motion.dispose(); resolve([event]); },
      listen: (type, handler) => window.addEventListener(type, handler, {capture: true, signal: controller.signal}),
    });
    // The input was on the document; a different, previously unseen container scrolls.
    motion.noteScrollIntent(document);
    document.querySelector('#scroller').scrollTop = 800;
  })`);
  expect(events).toHaveLength(1);
  expect(events[0].from).toBeUndefined();
  expect(events[0].to).toEqual([0, 800]);
});

it('records horizontal keyboard scrolling', async () => {
  const page = await pageWithScroll(true);
  const events = await install(page);
  await page.locator('#scroller').focus();
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(() => events.filter((e) => e.type === 'scroll').length)
    .toBe(1);
  const scroll = events.find((e) => e.type === 'scroll')!;
  expect(scroll.from).toEqual([0, 0]);
  expect(scroll.to[0]).toBeGreaterThan(0);
});

it('retains scrolling after a held key repeats beyond the intent window', async () => {
  const page = await pageWithScroll(true);
  const events = await install(page);
  await page.locator('#scroller').focus();
  await page.keyboard.down('ArrowDown');
  await expect
    .poll(() => events.filter((e) => e.type === 'scroll').length)
    .toBe(1);
  // The first key is now outside the 250ms intent window; Playwright marks the
  // second down without an up as autoRepeat, like holding a physical key.
  await page.waitForTimeout(300);
  await page.keyboard.down('ArrowDown');
  await page.keyboard.up('ArrowDown');
  await expect
    .poll(() => events.filter((e) => e.type === 'scroll').length)
    .toBe(2);
  const scrolls = events.filter((e) => e.type === 'scroll');
  expect(scrolls[1].from).toEqual(scrolls[0].to);
  expect(scrolls[1].to[1]).toBeGreaterThan(scrolls[0].to[1]);
});
