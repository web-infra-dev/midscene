import { describe, expect, it } from '@rstest/core';
import {
  GROUNDING_LOCATES_PER_TEST,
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
