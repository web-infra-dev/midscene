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

it.each(['text', 'attributes', 'uniqueness'])(
  'refreshes %s on a rapidly resampled element while retaining its identity',
  async (change) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent('<button>Start</button>');
      const result = await page.evaluate<{
        firstKey: string;
        nextKey: string;
        name: string;
        locators: string[];
        allUnique: boolean;
      }>(`(() => {
        const probe = (${createProbeTargets.toString()})({budgetMs: 100}, 'test');
        const button = document.querySelector('button');
        const first = probe.sampleTarget(button);
        const change = ${JSON.stringify(change)};
        if (change === 'text') button.textContent = 'Stop';
        if (change === 'attributes') {
          button.setAttribute('aria-label', 'Pause');
          button.setAttribute('data-label', 'pause');
        }
        if (change === 'uniqueness') document.body.append(button.cloneNode(true));
        const next = probe.sampleTarget(button);
        return {
          firstKey: first.key,
          nextKey: next.key,
          name: next.fingerprint.name,
          locators: next.locators.map(l => l.value),
          allUnique: next.locators.every(l => {
            const matches = document.evaluate(l.value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            return matches.snapshotLength === 1 && matches.snapshotItem(0) === button;
          }),
        };
      })()`);
      expect(result.nextKey).toBe(result.firstKey);
      expect(result.name).toBe(
        change === 'text'
          ? 'Stop'
          : change === 'attributes'
            ? 'Pause'
            : 'Start',
      );
      expect(result.allUnique).toBe(true);
      if (change === 'text')
        expect(result.locators.some((value) => value.includes("='Stop'"))).toBe(
          true,
        );
      if (change === 'attributes')
        expect(
          result.locators.some((value) =>
            value.includes("@aria-label='Pause'"),
          ),
        ).toBe(true);
    } finally {
      await browser.close();
    }
  },
);
