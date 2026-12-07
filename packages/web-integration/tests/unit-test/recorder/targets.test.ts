import { expect, it } from '@rstest/core';
import { chromium } from 'playwright';
import { createProbeTargets } from '../../../src/recorder/probe-targets';

it('finds unique semantic options without accepting random, long or ambiguous data values', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button role="option" data-label="bug"><strong>bug</strong><span>${'Long description '.repeat(20)}</span></button>
      <div role="option" data-label="documentation"><strong>documentation</strong><span>${'Long description '.repeat(20)}</span></div>
      <span id="accessible-title">Feature request</span><div role="option" aria-labelledby="accessible-title">Detailed description</div>
      <div role="option" data-value="a81f006e199b">Duplicate</div>
      <div role="option" data-value="${'x'.repeat(140)}">Duplicate</div>
      <div role="option" data-label="same">Duplicate</div><div role="option" data-label="same">Duplicate</div>
      <div role="option"><strong>enhancement</strong><span>${'Description '.repeat(20)}</span></div>
    `);
    const results = await page.evaluate<
      Array<{
        locators: Array<{ value: string; tier: string }>;
        fingerprint: { name: string };
      }>
    >(`(() => {
      const probe = (${createProbeTargets.toString()})({budgetMs: 100}, 'test');
      return [...document.querySelectorAll('[role=option]')].map(el => probe.sampleTarget(el));
    })()`);
    expect(
      results[0].locators.some((l: { value: string }) =>
        l.value.includes("@data-label='bug'"),
      ),
    ).toBe(true);
    expect(
      results[1].locators.some((l: { value: string }) =>
        l.value.includes('documentation'),
      ),
    ).toBe(true);
    expect(
      results[1].locators.some((l) =>
        l.value.includes("@data-label='documentation'"),
      ),
    ).toBe(true);
    expect(results[2].fingerprint.name).toBe('Feature request');
    expect(
      results[2].locators.some((l: { value: string }) =>
        l.value.includes('@aria-labelledby'),
      ),
    ).toBe(true);
    expect(
      results[7].locators.some(
        (l) => l.tier === 'text' && l.value.includes('enhancement'),
      ),
    ).toBe(true);
    for (const result of results.slice(3, 7)) {
      expect(
        result.locators.every((l: { tier: string }) => l.tier === 'structural'),
      ).toBe(true);
    }
  } finally {
    await browser.close();
  }
});
