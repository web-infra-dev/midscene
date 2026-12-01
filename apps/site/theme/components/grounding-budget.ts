export const GROUNDING_LOCATES_PER_TEST = 10;

export type ScreenshotResolution = readonly [width: number, height: number];

type TokenFit = { slope: number; intercept: number };

export type ScreenshotTokenMetrics = {
  tokenFit: { input: TokenFit; output: TokenFit };
  pricing?: { inputPerToken: number; outputPerToken: number };
};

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

export function estimateGroundingAtResolution(
  [width, height]: ScreenshotResolution,
  metrics?: ScreenshotTokenMetrics,
) {
  if (!metrics) return null;

  const { tokenFit, pricing } = metrics;
  const pixels = width * height;
  const inputTokens = Math.max(
    0,
    pixels * tokenFit.input.slope + tokenFit.input.intercept,
  );
  const outputTokens = Math.max(
    0,
    pixels * tokenFit.output.slope + tokenFit.output.intercept,
  );
  const cost = pricing
    ? inputTokens * pricing.inputPerToken +
      outputTokens * pricing.outputPerToken
    : null;
  const budget =
    pricing?.inputPerToken === 0 && pricing.outputPerToken === 0
      ? ('free' as const)
      : estimateGroundingBudget(cost === null ? null : 1 / cost);

  return { inputTokens, outputTokens, budget };
}
