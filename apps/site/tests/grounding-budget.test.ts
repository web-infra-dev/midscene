import { describe, expect, it } from '@rstest/core';
import {
  GROUNDING_LOCATES_PER_TEST,
  type ScreenshotTokenMetrics,
  estimateGroundingAtResolution,
  estimateGroundingBudget,
} from '../theme/components/grounding-budget';

// Raw Economy for DeepSeek V4.1 Flash in the published Grounding Benchmark.
const publishedEconomy = 27_183.079946253612;

describe('Grounding budget estimates', () => {
  it('estimates coverage for one dollar at ten locates per test', () => {
    expect(GROUNDING_LOCATES_PER_TEST).toBe(10);
    expect(estimateGroundingBudget(publishedEconomy)).toEqual({
      locates: 27_183,
      tests: 2_718,
    });
  });

  it.each([
    [0.5, { locates: 0, tests: 0 }],
    [9.99, { locates: 9, tests: 0 }],
    [10, { locates: 10, tests: 1 }],
    [19.99, { locates: 19, tests: 1 }],
  ] as const)(
    'counts only whole locates and complete tests for %s',
    (rate, estimate) => {
      expect(estimateGroundingBudget(rate)).toEqual(estimate);
    },
  );

  it.each([null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid Economy rate %s',
    (rate) => {
      expect(estimateGroundingBudget(rate)).toBeNull();
    },
  );

  it('rejects totals beyond the safe integer range', () => {
    expect(estimateGroundingBudget(Number.MAX_SAFE_INTEGER)).toEqual({
      locates: Number.MAX_SAFE_INTEGER,
      tests: 900_719_925_474_099,
    });
    expect(estimateGroundingBudget(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(estimateGroundingBudget(Number.MAX_VALUE)).toBeNull();
  });
});

describe('Grounding estimates for a screenshot resolution', () => {
  const metrics: ScreenshotTokenMetrics = {
    tokenFit: {
      input: {
        points: [
          { pixels: 100, tokens: 10 },
          { pixels: 200, tokens: 30 },
          { pixels: 400, tokens: 40 },
        ],
      },
      output: {
        points: [
          { pixels: 100, tokens: 9 },
          { pixels: 200, tokens: 11 },
          { pixels: 400, tokens: 11 },
        ],
      },
    },
    pricing: { inputPerToken: 0.001, outputPerToken: 0.002 },
  };

  it('interpolates both token fits and estimates the same cost for equal areas', () => {
    const estimate = {
      inputTokens: 20,
      outputTokens: 10,
      budget: { locates: 25, tests: 2 },
    };
    expect(estimateGroundingAtResolution([10, 15], metrics)).toEqual(estimate);
    expect(estimateGroundingAtResolution([5, 30], metrics)).toEqual(estimate);
    expect(estimateGroundingAtResolution([30, 10], metrics)).toMatchObject({
      inputTokens: 35,
      outputTokens: 11,
    });
  });

  it('uses the nearest endpoint in both fits outside the observed areas', () => {
    expect(estimateGroundingAtResolution([5, 10], metrics)).toMatchObject({
      inputTokens: 10,
      outputTokens: 9,
    });
    expect(estimateGroundingAtResolution([50, 10], metrics)).toMatchObject({
      inputTokens: 40,
      outputTokens: 11,
    });
  });

  it('applies the full API credit before rounding locates and tests', () => {
    expect(estimateGroundingAtResolution([30, 10], metrics)).toMatchObject({
      budget: { locates: 17, tests: 1 },
    });
    expect(estimateGroundingAtResolution([30, 10], metrics, 100)).toMatchObject(
      {
        budget: { locates: 1_754, tests: 175 },
      },
    );
  });

  it('prices fractional token estimates before rounding the available steps', () => {
    expect(
      estimateGroundingAtResolution([1, 1], {
        tokenFit: {
          input: { points: [{ pixels: 4, tokens: 0.125 }] },
          output: { points: [{ pixels: 4, tokens: 0.0625 }] },
        },
        pricing: { inputPerToken: 0.1, outputPerToken: 0.2 },
      }),
    ).toEqual({
      inputTokens: 0.125,
      outputTokens: 0.0625,
      budget: { locates: 40, tests: 4 },
    });
  });

  it('keeps a zero-cost paid estimate unavailable', () => {
    expect(
      estimateGroundingAtResolution([10, 10], {
        tokenFit: {
          input: { points: [{ pixels: 100, tokens: 0 }] },
          output: { points: [{ pixels: 100, tokens: 0 }] },
        },
        pricing: metrics.pricing,
      }),
    ).toEqual({ inputTokens: 0, outputTokens: 0, budget: null });
  });

  it('shows estimated usage without a reference price and recognizes free usage', () => {
    expect(estimateGroundingAtResolution([128, 128])).toBeNull();
    expect(
      estimateGroundingAtResolution([10, 15], {
        tokenFit: metrics.tokenFit,
      }),
    ).toEqual({ inputTokens: 20, outputTokens: 10, budget: null });
    expect(
      estimateGroundingAtResolution([10, 15], {
        ...metrics,
        pricing: { inputPerToken: 0, outputPerToken: 0 },
      }),
    ).toEqual({ inputTokens: 20, outputTokens: 10, budget: 'free' });
  });
});
