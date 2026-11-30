export const GROUNDING_LOCATES_PER_TEST = 10;

export function estimateGroundingBudget(
  casesPerDollar: number | null,
): { locates: number; tests: number } | null {
  if (
    casesPerDollar === null ||
    !Number.isFinite(casesPerDollar) ||
    casesPerDollar <= 0
  ) {
    return null;
  }

  const locates = Math.floor(casesPerDollar);
  if (!Number.isSafeInteger(locates)) return null;

  return { locates, tests: Math.floor(locates / GROUNDING_LOCATES_PER_TEST) };
}
