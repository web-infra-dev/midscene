import { getModelAdapter } from '@/ai-model/models';
import { describe, expect, it } from '@rstest/core';

const adapter = getModelAdapter('muse-ember');
const locate = adapter.locate;
if (locate.kind !== 'standard') {
  throw new Error('Expected standard localization');
}
const { protocol, resultCodec } = locate.element;
const parse = (content: string) =>
  protocol.parseRawResponse(content, resultCodec.promptSpec);
const locateBbox = (content: string) => {
  const result = parse(content);
  if (result.kind !== 'located') {
    throw new Error('Expected a located bounding box');
  }
  return resultCodec.toPixelResult(result.target, {
    preparedSize: { width: 3000, height: 2000 },
  });
};

describe('Muse Ember adapter', () => {
  it('uses the answer without treating encrypted reasoning as readable text', () => {
    const message = {
      role: 'assistant' as const,
      content: '391',
      refusal: null,
      reasoning: null,
      reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque' }],
    };
    expect(adapter.chatCompletion.extractContentAndReasoning(message)).toEqual({
      content: '391',
      reasoning_content: '',
    });
  });

  it('requests only bbox, mapped independently on each axis', () => {
    const instructions = protocol.buildResponseInstructions(
      resultCodec.promptSpec,
    );
    expect(instructions).toContain('"bbox"');
    expect(instructions).not.toContain('"bbox_2d"');
    expect(instructions).toContain('[xmin, ymin, xmax, ymax]');
    expect(instructions).toContain('0-1000');
    expect(locateBbox('{"bbox":[100,200,200,300]}')).toEqual({
      center: [451, 501],
      rect: { left: 300, top: 400, width: 301, height: 201 },
    });
    expect(() => parse('{"bbox_2d":[100,200,200,300]}')).toThrow(
      'Missing required coordinate field "bbox"',
    );
  });

  it('uses the standard search-area protocol', () => {
    const searchArea = locate.searchArea;
    if (!searchArea) {
      throw new Error('Expected standard search-area localization');
    }
    const promptSpec = searchArea.resultCodec.promptSpec;
    expect(searchArea.protocol.buildResponseInstructions(promptSpec)).toContain(
      '"references_bbox"',
    );
    expect(
      searchArea.protocol.parseRawResponse(
        '{"bbox":[100,200,200,300],"references_bbox":[[40,50,60,70]]}',
        promptSpec,
      ),
    ).toEqual({
      kind: 'located',
      target: [100, 200, 200, 300],
      references: [[40, 50, 60, 70]],
    });
  });

  it('reports missing targets and rejects malformed or out-of-range boxes', () => {
    expect(parse('{"bbox":[],"error":"not found"}')).toEqual({
      kind: 'not-found',
      error: 'not found',
    });
    for (const response of [
      '{"x":10,"y":20}',
      '{"bbox":[10,20,30]}',
      '{"bbox":[10,20,1001,40]}',
      '{"bbox":[30,20,10,40]}',
    ]) {
      expect(() => locateBbox(response)).toThrow();
    }
  });

  describe.each([
    { baseURL: 'https://api.meta.ai/v1', openRouter: false },
    { baseURL: 'https://openrouter.ai/api/v1', openRouter: true },
  ])('$baseURL', ({ baseURL, openRouter }) => {
    it.each([undefined, false, true, 'default'] as const)(
      'maps reasoning=%s',
      (reasoningEnabled) => {
        const { config } = adapter.chatCompletion.buildChatCompletionParams({
          baseURL,
          userConfig: {
            reasoningEnabled,
            reasoningEffort: 'high',
            reasoningBudget: 0,
            temperature: 0.3,
          },
        });
        const effort = reasoningEnabled === true ? 'high' : 'minimal';
        expect(config).toEqual({
          temperature: 0.3,
          ...(reasoningEnabled === 'default'
            ? {}
            : openRouter
              ? {
                  reasoning: {
                    effort,
                    ...(reasoningEnabled === true ? { max_tokens: 0 } : {}),
                  },
                }
              : { reasoning_effort: effort }),
        });
      },
    );

    it('uses medium when reasoning is enabled without an explicit effort', () => {
      const { config } = adapter.chatCompletion.buildChatCompletionParams({
        baseURL,
        userConfig: { reasoningEnabled: true },
      });
      expect(config).toEqual({
        temperature: 0,
        ...(openRouter
          ? { reasoning: { effort: 'medium' } }
          : { reasoning_effort: 'medium' }),
      });
    });
  });
});
