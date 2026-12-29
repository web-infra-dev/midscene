import {
  ifLocateParamHasLocatedPixelResult,
  transformLogicalElementToScreenshot,
  transformLogicalRectToScreenshotRect,
} from '@/agent/utils';
import { describe, expect, it, rs } from '@rstest/core';
describe('ifLocateParamHasLocatedPixelResult', () => {
  it.each([
    null,
    1,
    'invalid',
    {},
    { rect: { left: 0, top: 0, width: 1, height: 1 } },
  ])('rejects a pixel result without a center: %j', (locatedPixelResult) => {
    expect(
      ifLocateParamHasLocatedPixelResult({
        prompt: 'target',
        locatedPixelResult,
      }),
    ).toBe(false);
  });
  it('should return true when locatedPixelResult.center is valid array with 2 elements', () => {
    const param = {
      prompt: 'test element',
      locatedPixelResult: { center: [200, 300] as [number, number] },
    };
    expect(ifLocateParamHasLocatedPixelResult(param)).toBe(true);
  });

  it('should return false when locatedPixelResult is undefined', () => {
    const param = {
      prompt: 'test element',
    };
    expect(ifLocateParamHasLocatedPixelResult(param)).toBe(false);
  });

  it('should return false when locatedPixelResult.center is not an array', () => {
    const param = {
      prompt: 'test element',
      locatedPixelResult: { center: 'not an array' as any },
    };
    expect(ifLocateParamHasLocatedPixelResult(param)).toBe(false);
  });

  it('should return false when locatedPixelResult.center array length is not 2', () => {
    const param1 = {
      prompt: 'test element',
      locatedPixelResult: { center: [100] as any },
    };
    expect(ifLocateParamHasLocatedPixelResult(param1)).toBe(false);

    const param2 = {
      prompt: 'test element',
      locatedPixelResult: { center: [100, 200, 300] as any },
    };
    expect(ifLocateParamHasLocatedPixelResult(param2)).toBe(false);

    const param3 = {
      prompt: 'test element',
      locatedPixelResult: { center: [100, 200, 300, 400, 500] as any },
    };
    expect(ifLocateParamHasLocatedPixelResult(param3)).toBe(false);
  });

  it('should return false when locatedPixelResult.center is null', () => {
    const param = {
      prompt: 'test element',
      locatedPixelResult: { center: null as any },
    };
    expect(ifLocateParamHasLocatedPixelResult(param)).toBe(false);
  });

  it('should return false when locatedPixelResult.center contains non-finite or non-number values', () => {
    expect(
      ifLocateParamHasLocatedPixelResult({
        prompt: 'test element',
        locatedPixelResult: { center: [100, Number.NaN, 300, 400] as any },
      }),
    ).toBe(false);
    expect(
      ifLocateParamHasLocatedPixelResult({
        prompt: 'test element',
        locatedPixelResult: { center: [100, '200', 300, 400] as any },
      }),
    ).toBe(false);
  });
});

describe('shrunkShotToLogicalRatio', () => {
  it('scales an existing center independently from the retained rect', () => {
    expect(
      transformLogicalElementToScreenshot(
        {
          description: 'test element',
          center: [150.125, 250.125],
          rect: { left: 100.2, top: 200.2, width: 80.2, height: 40.2 },
        },
        2,
      ),
    ).toStrictEqual({
      description: 'test element',
      center: [300.25, 500.25],
      rect: { left: 200, top: 400, width: 160, height: 80 },
    });
  });

  it('transformLogicalElementToScreenshot with shrunkShotToLogicalRatio=1', () => {
    expect(
      transformLogicalElementToScreenshot(
        {
          description: 'test element',
          center: [150, 250],
        },
        1,
      ),
    ).toStrictEqual({
      description: 'test element',
      center: [150, 250],
    });
  });

  it('transformLogicalElementToScreenshot with shrunkShotToLogicalRatio=2', () => {
    expect(
      transformLogicalElementToScreenshot(
        {
          description: 'test element',
          center: [150, 250],
        },
        2,
      ),
    ).toStrictEqual({
      description: 'test element',
      center: [300, 500],
    });
  });

  it('transformLogicalRectToScreenshotRect with shrunkShotToLogicalRatio=1', () => {
    expect(
      transformLogicalRectToScreenshotRect(
        {
          left: 100,
          top: 200,
          width: 300,
          height: 400,
        },
        1,
      ),
    ).toStrictEqual({
      left: 100,
      top: 200,
      width: 300,
      height: 400,
    });
  });

  it('transformLogicalRectToScreenshotRect with shrunkShotToLogicalRatio=2', () => {
    expect(
      transformLogicalRectToScreenshotRect(
        {
          left: 100,
          top: 200,
          width: 300,
          height: 400,
        },
        2,
      ),
    ).toStrictEqual({
      left: 200,
      top: 400,
      width: 600,
      height: 800,
    });
  });
});
