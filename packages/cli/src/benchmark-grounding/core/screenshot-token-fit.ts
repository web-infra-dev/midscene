export type ScreenshotTokenSample = {
  area: number;
  inputTokens: number;
  outputTokens: number;
};

type IsotonicTokenFit = {
  points: { pixels: number; tokens: number }[];
};

export type ScreenshotTokenFit = {
  input: IsotonicTokenFit;
  output: IsotonicTokenFit;
};

function fitIsotonicTokens(
  samples: ScreenshotTokenSample[],
  tokenKey: 'inputTokens' | 'outputTokens',
): IsotonicTokenFit {
  const byArea = new Map<number, { sum: number; count: number }>();
  for (const { area, [tokenKey]: tokens } of samples) {
    const group = byArea.get(area);
    if (group) {
      group.sum += tokens;
      group.count++;
    } else {
      byArea.set(area, { sum: tokens, count: 1 });
    }
  }

  const blocks: { start: number; end: number; sum: number; count: number }[] =
    [];
  // Pool adjacent decreasing blocks, weighting each pixel count by its sample count.
  for (const [area, group] of [...byArea].sort(
    ([left], [right]) => left - right,
  )) {
    const block = { start: area, end: area, ...group };
    while (blocks.length) {
      const previous = blocks[blocks.length - 1];
      if (previous.sum / previous.count < block.sum / block.count) break;
      blocks.pop();
      block.start = previous.start;
      block.sum += previous.sum;
      block.count += previous.count;
    }
    blocks.push(block);
  }

  const points: IsotonicTokenFit['points'] = [];
  for (const { start, end, sum, count } of blocks) {
    const tokens = sum / count;
    points.push({ pixels: start, tokens });
    if (end !== start) points.push({ pixels: end, tokens });
  }
  return { points };
}

export function fitScreenshotTokens(
  samples: ScreenshotTokenSample[],
): ScreenshotTokenFit {
  return {
    input: fitIsotonicTokens(samples, 'inputTokens'),
    output: fitIsotonicTokens(samples, 'outputTokens'),
  };
}
