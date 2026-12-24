import { fitScreenshotTokens } from '@/benchmark-grounding/core/screenshot-token-fit';
import { describe, expect, it } from '@rstest/core';

describe('screenshot token fits', () => {
  it('pools decreasing blocks by sample count and keeps the endpoints of each plateau', () => {
    const samples = [
      { area: 5, inputTokens: 100, outputTokens: 20 },
      { area: 2, inputTokens: 10, outputTokens: 8 },
      { area: 3, inputTokens: 100, outputTokens: 4 },
      { area: 4, inputTokens: 60, outputTokens: 20 },
      { area: 1, inputTokens: 10, outputTokens: 2 },
      { area: 4, inputTokens: 80, outputTokens: 20 },
      { area: 6, inputTokens: 100, outputTokens: 20 },
    ];

    expect(fitScreenshotTokens(samples)).toEqual({
      input: {
        points: [
          { pixels: 1, tokens: 10 },
          { pixels: 2, tokens: 10 },
          { pixels: 3, tokens: 80 },
          { pixels: 4, tokens: 80 },
          { pixels: 5, tokens: 100 },
          { pixels: 6, tokens: 100 },
        ],
      },
      output: {
        points: [
          { pixels: 1, tokens: 2 },
          { pixels: 2, tokens: 6 },
          { pixels: 3, tokens: 6 },
          { pixels: 4, tokens: 20 },
          { pixels: 6, tokens: 20 },
        ],
      },
    });
  });

  it('fits input and output independently when there are only two pixel counts', () => {
    expect(
      fitScreenshotTokens([
        { area: 8, inputTokens: 30, outputTokens: 2 },
        { area: 16, inputTokens: 60, outputTokens: 0 },
      ]),
    ).toEqual({
      input: {
        points: [
          { pixels: 8, tokens: 30 },
          { pixels: 16, tokens: 60 },
        ],
      },
      output: {
        points: [
          { pixels: 8, tokens: 1 },
          { pixels: 16, tokens: 1 },
        ],
      },
    });
  });

  it('uses one point per token type when all screenshots have the same pixel count', () => {
    expect(
      fitScreenshotTokens([
        { area: 8, inputTokens: 30, outputTokens: 2 },
        { area: 8, inputTokens: 20, outputTokens: 4 },
      ]),
    ).toEqual({
      input: { points: [{ pixels: 8, tokens: 25 }] },
      output: { points: [{ pixels: 8, tokens: 3 }] },
    });
  });
});
