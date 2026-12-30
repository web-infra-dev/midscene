import { describe, expect, it } from '@rstest/core';
import { sanitizeJsonViewData } from '../src/components/detail-panel/json-view-data';

describe('sanitizeJsonViewData', () => {
  it('omits image data only above 1000 characters, regardless of field path', () => {
    const atLimit = 'data:image/png;base64,'.padEnd(1000, 'A');
    const long = `${atLimit}A`;
    const task = {
      uiContext: { screenshot: { base64: atLimit, capturedAt: 123 } },
      param: { images: [{ url: long, name: 'ReplayBook' }] },
      output: [long, { custom: long }],
    };
    const omitted = '[embedded image omitted]';
    expect(sanitizeJsonViewData(task)).toEqual({
      uiContext: { screenshot: { base64: atLimit, capturedAt: 123 } },
      param: { images: [{ url: omitted, name: 'ReplayBook' }] },
      output: [omitted, { custom: omitted }],
    });
    expect(task.param.images[0].url).toBe(long);
  });

  it('keeps short examples, remote URLs and long text without the prefix', () => {
    const task = {
      param: {
        userInstruction: 'data:image/png;base64,xxx 是什么意思？',
        images: [{ url: 'https://example.org/image.png' }],
      },
      screenshot: { base64: 'data:image/jpeg;base64,AAA' },
      output: 'Example: data:image/png;base64,'.padEnd(1200, 'A'),
      payload: 'data:text/plain;base64,'.padEnd(1200, 'A'),
    };
    expect(sanitizeJsonViewData(task)).toEqual(task);
  });

  it('does not invoke screenshot base64 lazy getters', () => {
    let base64GetterCalled = false;
    const screenshot = Object.defineProperties(
      {},
      {
        base64: {
          enumerable: true,
          get() {
            base64GetterCalled = true;
            return 'data:image/png;base64,AAA';
          },
        },
        capturedAt: {
          enumerable: true,
          value: 123,
        },
      },
    );

    const result = sanitizeJsonViewData({ uiContext: { screenshot } });

    expect(base64GetterCalled).toBe(false);
    expect(result).toEqual({
      uiContext: {
        screenshot: {
          capturedAt: 123,
        },
      },
    });
  });

  it('marks circular references without recursing forever', () => {
    const value: { name: string; self?: unknown } = { name: 'root' };
    value.self = value;

    expect(sanitizeJsonViewData(value)).toEqual({
      name: 'root',
      self: '[Circular]',
    });
  });

  it('expands shared child objects instead of treating them as circular', () => {
    const child = { value: 1 };
    const result = sanitizeJsonViewData({
      first: child,
      second: child,
    });

    expect(result).toEqual({
      first: { value: 1 },
      second: { value: 1 },
    });
  });
});
