import { describe, expect, it } from '@rstest/core';
import {
  GROUNDING_LOCATES_PER_TEST,
  type ScreenshotTokenMetrics,
  estimateGroundingAtResolution,
  estimateGroundingBudget,
} from '../theme/components/grounding-budget';

// Raw Economy for DeepSeek V4.1 Flash in the published Grounding Benchmark.
const publishedEconomy = 16_093.25850182707;

describe('Grounding budget estimates', () => {
  it('estimates coverage for one dollar at ten locates per test', () => {
    expect(GROUNDING_LOCATES_PER_TEST).toBe(10);
    expect(estimateGroundingBudget(publishedEconomy)).toEqual({
      locates: 16_093,
      tests: 1_609,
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
      input: { slope: 1 / 16, intercept: 512 },
      output: { slope: 1 / 512, intercept: 16 },
    },
    pricing: { inputPerToken: 0.000001, outputPerToken: 0.000002 },
  };

  it('uses the same token counts and cost for screenshots with equal area', () => {
    const estimate = {
      inputTokens: 1_536,
      outputTokens: 48,
      budget: { locates: 612, tests: 61 },
    };
    expect(estimateGroundingAtResolution([128, 128], metrics)).toEqual(
      estimate,
    );
    expect(estimateGroundingAtResolution([64, 256], metrics)).toEqual(estimate);
  });

  it('applies the fitted slopes and intercepts independently', () => {
    expect(estimateGroundingAtResolution([256, 256], metrics)).toEqual({
      inputTokens: 4_608,
      outputTokens: 144,
      budget: { locates: 204, tests: 20 },
    });
  });

  it('prices fractional token estimates before rounding the available steps', () => {
    expect(
      estimateGroundingAtResolution([1, 1], {
        tokenFit: {
          input: { slope: 1 / 16, intercept: 1 / 16 },
          output: { slope: 1 / 32, intercept: 1 / 32 },
        },
        pricing: { inputPerToken: 0.1, outputPerToken: 0.2 },
      }),
    ).toEqual({
      inputTokens: 0.125,
      outputTokens: 0.0625,
      budget: { locates: 40, tests: 4 },
    });
  });

  it('clamps negative token predictions and keeps a zero-cost paid estimate unavailable', () => {
    const declining: ScreenshotTokenMetrics = {
      tokenFit: {
        input: { slope: -8, intercept: 20 },
        output: { slope: -4, intercept: 7 },
      },
      pricing: { inputPerToken: 0.1, outputPerToken: 0.2 },
    };
    expect(estimateGroundingAtResolution([2, 1], declining)).toEqual({
      inputTokens: 4,
      outputTokens: 0,
      budget: { locates: 2, tests: 0 },
    });
    expect(estimateGroundingAtResolution([4, 1], declining)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      budget: null,
    });
  });

  it('shows estimated usage without a reference price and recognizes free usage', () => {
    expect(estimateGroundingAtResolution([128, 128])).toBeNull();
    expect(
      estimateGroundingAtResolution([128, 128], {
        tokenFit: metrics.tokenFit,
      }),
    ).toEqual({ inputTokens: 1_536, outputTokens: 48, budget: null });
    expect(
      estimateGroundingAtResolution([128, 128], {
        ...metrics,
        pricing: { inputPerToken: 0, outputPerToken: 0 },
      }),
    ).toEqual({ inputTokens: 1_536, outputTokens: 48, budget: 'free' });
  });
});
