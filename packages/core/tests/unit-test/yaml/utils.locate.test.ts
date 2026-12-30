import { locateParamStr } from '@/agent/ui-utils';
import { ScreenshotItem } from '@/index';
import {
  buildDetailedLocateParam,
  buildDetailedLocateParamAndRestParams,
} from '@/yaml/utils';
import { describe, expect, it } from '@rstest/core';
describe('buildDetailedLocateParam', () => {
  it('should build basic detailed locate param from string prompt', () => {
    const locatePrompt = 'Click on the login button';
    const result = buildDetailedLocateParam(locatePrompt);

    expect(result).toEqual({
      prompt: 'Click on the login button',
      deepLocate: false,
      cacheable: true,
      xpath: undefined,
    });
  });

  it('should build detailed locate param with options', () => {
    const locatePrompt = 'Find the submit button';
    const options = {
      deepLocate: true,
      cacheable: false,
      xpath: '//button[@type="submit"]',
      // prompt: 'Override prompt',
    };
    const result = buildDetailedLocateParam(locatePrompt, options);

    expect(result).toMatchInlineSnapshot(`
      {
        "cacheable": false,
        "deepLocate": true,
        "prompt": "Find the submit button",
        "xpath": "//button[@type=\"submit\"]",
      }
    `);
  });

  it('should handle partial options with defaults', () => {
    const locatePrompt = 'Locate the search input';
    const options = {
      deepLocate: true,
      // cacheable and xpath not provided - should use defaults
    };
    const result = buildDetailedLocateParam(locatePrompt, options);

    expect(result).toEqual({
      prompt: 'Locate the search input',
      deepLocate: true,
      cacheable: true, // default value
      xpath: undefined, // default value
    });
  });

  it('should unwrap prompt-only object prompts to avoid double nesting', () => {
    const locatePrompt = {
      prompt: 'Please determine whether there is a specific on the page.',
    };

    const result = buildDetailedLocateParam(locatePrompt);

    expect(result).toEqual({
      prompt: 'Please determine whether there is a specific on the page.',
      deepLocate: false,
      cacheable: true,
      xpath: undefined,
    });
  });
});

describe('buildDetailedLocateParamAndRestParams', () => {
  it('should build detailed locate param and empty rest params when no extra options', () => {
    const locatePrompt = 'Click on the login button';
    const result = buildDetailedLocateParamAndRestParams(
      locatePrompt,
      undefined,
    );

    expect(result.locateParam).toEqual({
      prompt: 'Click on the login button',
      deepLocate: false,
      cacheable: true,
      xpath: undefined,
    });
    expect(result.restParams).toEqual({});
  });

  it('should build detailed locate param and extract uiContext to restParams', () => {
    const locatePrompt = 'Find the submit button';
    const mockPageContext = {
      tree: { node: null, children: [] },
      shotSize: { width: 800, height: 600 },
      shrunkShotToLogicalRatio: 1,
      screenshot: ScreenshotItem.create('mock-base64-string', Date.now()),
    };
    const options = {
      deepLocate: true,
      cacheable: false,
      xpath: '//button[@type="submit"]',
      prompt: 'Override prompt',
      uiContext: mockPageContext,
    };
    const result = buildDetailedLocateParamAndRestParams(locatePrompt, options);

    expect(result.locateParam).toMatchInlineSnapshot(`
      {
        "cacheable": false,
        "deepLocate": true,
        "prompt": "Find the submit button",
        "xpath": "//button[@type="submit"]",
      }
    `);
    expect(result.restParams).toEqual({
      uiContext: mockPageContext,
    });
  });

  it('should handle multiple rest params', () => {
    const locatePrompt = 'Locate the search input';
    const options = {
      deepLocate: true,
      uiContext: {
        tree: { node: null, children: [] },
        shotSize: { width: 1024, height: 768 },
        shrunkShotToLogicalRatio: 1,
        screenshotBase64: 'mock-base64-string',
      },
      customParam1: 'value1',
      customParam2: 42,
      customParam3: true,
    } as any; // Using 'as any' because these custom params aren't in LocateOption type
    const result = buildDetailedLocateParamAndRestParams(locatePrompt, options);

    expect(result.locateParam).toEqual({
      prompt: 'Locate the search input',
      deepLocate: true,
      cacheable: true,
      xpath: undefined,
    });
    expect(result.restParams).toEqual({
      uiContext: {
        tree: { node: null, children: [] },
        shotSize: { width: 1024, height: 768 },
        shrunkShotToLogicalRatio: 1,
        screenshotBase64: 'mock-base64-string',
      },
      customParam1: 'value1',
      customParam2: 42,
      customParam3: true,
    });
  });

  it('should handle null options', () => {
    const locatePrompt = 'Test prompt';
    const result = buildDetailedLocateParamAndRestParams(
      locatePrompt,
      null as any,
    );

    expect(result.locateParam).toEqual({
      prompt: 'Test prompt',
      deepLocate: false,
      cacheable: true,
      xpath: undefined,
    });
    expect(result.restParams).toEqual({});
  });
});
describe('buildDetailedLocateParam', () => {
  it('preserves per-call context separately from the locate prompt', () => {
    const result = buildDetailedLocateParam('Click the checkout button', {
      context: 'The current user is a wholesale customer.',
    });

    expect(result?.prompt).toBe('Click the checkout button');
    expect(result?.userContext).toBe(
      'The current user is a wholesale customer.',
    );
    expect(locateParamStr(result)).toBe('Click the checkout button');
  });

  it('preserves the multimodal locate prompt', () => {
    const result = buildDetailedLocateParam(
      {
        prompt: 'Click the icon',
        images: [
          {
            name: 'target icon',
            url: 'https://example.com/icon.png',
          },
        ],
        convertHttpImage2Base64: true,
      },
      {
        cacheable: false,
      },
    );

    expect(result).toEqual({
      prompt: {
        prompt: 'Click the icon',
        images: [
          {
            name: 'target icon',
            url: 'https://example.com/icon.png',
          },
        ],
        convertHttpImage2Base64: true,
      },
      deepLocate: false,
      cacheable: false,
      xpath: undefined,
    });
  });
});

describe('buildDetailedLocateParamAndRestParams', () => {
  it('consumes context without leaking it into action params', () => {
    const result = buildDetailedLocateParamAndRestParams(
      'Click the checkout button',
      {
        context: 'The current user is a wholesale customer.',
      },
    );

    expect(result.locateParam?.prompt).toBe('Click the checkout button');
    expect(result.locateParam?.userContext).toBe(
      'The current user is a wholesale customer.',
    );
    expect(result.restParams).not.toHaveProperty('context');
  });

  it('does not leak multimodal locate options into rest params', () => {
    const uiContext = {
      screenshot: {
        base64: 'mock-base64',
      },
      shotSize: { width: 100, height: 100 },
      deprecatedDpr: 1,
      shrunkShotToLogicalRatio: 1,
    } as any;

    const result = buildDetailedLocateParamAndRestParams(
      {
        prompt: 'Click the icon',
        images: [
          {
            name: 'target icon',
            url: 'https://example.com/icon.png',
          },
        ],
        convertHttpImage2Base64: true,
      },
      {
        cacheable: false,
        uiContext,
      },
    );

    expect(result.locateParam).toEqual({
      prompt: {
        prompt: 'Click the icon',
        images: [
          {
            name: 'target icon',
            url: 'https://example.com/icon.png',
          },
        ],
        convertHttpImage2Base64: true,
      },
      deepLocate: false,
      cacheable: false,
      xpath: undefined,
    });
    expect(result.restParams).toEqual({
      uiContext,
    });
  });
});
