export const GROUNDING_LOCATES_PER_TEST = 10;

export type ScreenshotResolution = readonly [width: number, height: number];

type IsotonicTokenFit = {
  points: readonly { pixels: number; tokens: number }[];
};

export type ScreenshotTokenMetrics = {
  tokenFit: { input: IsotonicTokenFit; output: IsotonicTokenFit };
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

function estimateTokens(pixels: number, { points }: IsotonicTokenFit) {
  let previous = points[0];
  if (!previous) throw new Error('Isotonic token fit has no points');
  if (pixels <= previous.pixels) return previous.tokens;

  for (let index = 1; index < points.length; index++) {
    const next = points[index];
    if (pixels <= next.pixels) {
      const fraction =
        (pixels - previous.pixels) / (next.pixels - previous.pixels);
      return previous.tokens + fraction * (next.tokens - previous.tokens);
    }
    previous = next;
  }
  return previous.tokens;
}

export function estimateGroundingAtResolution(
  [width, height]: ScreenshotResolution,
  metrics?: ScreenshotTokenMetrics,
  budgetDollars = 1,
) {
  if (!metrics) return null;

  const { tokenFit, pricing } = metrics;
  const pixels = width * height;
  const inputTokens = estimateTokens(pixels, tokenFit.input);
  const outputTokens = estimateTokens(pixels, tokenFit.output);
  const cost = pricing
    ? inputTokens * pricing.inputPerToken +
      outputTokens * pricing.outputPerToken
    : null;
  const budget =
    pricing?.inputPerToken === 0 && pricing.outputPerToken === 0
      ? ('free' as const)
      : estimateGroundingBudget(cost === null ? null : budgetDollars / cost);

  return { inputTokens, outputTokens, budget };
}
