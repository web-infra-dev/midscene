import { doubaoElementProtocol } from '@/ai-model/models/doubao/element-protocol';
import { buildElementLocateSystemPrompt } from '@/ai-model/prompt/locate';
import { createLocateResultPromptSpec } from '@/ai-model/shared/model-locate-result/prompt-spec';
import { describe, expect, it } from '@rstest/core';

const locatePromptSpec = createLocateResultPromptSpec({
  shape: 'point',
  order: 'xy',
  normalizedBy: 1000,
  normalizationBasis: 'image-size',
  rounding: 'round',
});
const parseElementResponse = (content: string) =>
  doubaoElementProtocol.parseRawResponse(content, locatePromptSpec);

describe('doubao element locate protocol', () => {
  it('shows both click and not_found as valid responses', () => {
    const prompt = buildElementLocateSystemPrompt({
      systemPromptIntroduction: doubaoElementProtocol.systemPromptIntroduction,
      responseInstructions:
        doubaoElementProtocol.buildResponseInstructions(locatePromptSpec),
    });

    expect(prompt).toContain('## Function Definition');
    const [click, notFound] = prompt
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    expect(click).toMatchObject({
      type: 'function',
      name: 'click',
      parameters: {
        required: ['point'],
      },
    });
    expect(prompt).toContain(
      '- You have access to the following two functions:',
    );
    expect(prompt).toContain(
      '<seed:tool_call><function name="click"><parameter name="point" string="true"><point>x y</point></parameter></function></seed:tool_call>',
    );
    expect(notFound).toMatchObject({
      type: 'function',
      name: 'not_found',
      parameters: { properties: {}, required: [] },
    });
    expect(prompt).toContain(
      '- If the requested element is absent or not visible, return only <seed:tool_call><function name="not_found"></function></seed:tool_call>. Do not guess coordinates or click a different element.',
    );
    expect(prompt).toContain('When no element is found:');
    expect(prompt).toContain(
      'When no element is found:\n<seed:tool_call><function name="not_found"></function></seed:tool_call>',
    );
    expect(prompt).not.toContain('think_never_used_');
    expect(prompt).toContain('normalized to 0-1000');
    expect(doubaoElementProtocol.expectedJsonObjectResponse).toBe(false);
  });

  it('uses the result adapter coordinate description', () => {
    const locatePromptSpec = createLocateResultPromptSpec({
      shape: 'point',
      order: 'xy',
      normalizedBy: 100,
      normalizationBasis: 'image-size',
      rounding: 'round',
    });

    const instructions =
      doubaoElementProtocol.buildResponseInstructions(locatePromptSpec);

    expect(instructions).toContain('normalized to 0-100');
    expect(instructions).not.toContain('normalized to 0-1000');
  });

  it('builds the element grounding user prompt', () => {
    const prompt = doubaoElementProtocol.buildUserPrompt('the Submit button');

    expect(prompt).toBe('Find: the Submit button');
  });

  it('parses the click tool call point', () => {
    expect(
      parseElementResponse(
        '<seed:tool_call><function name="click"><parameter name="point" string="true"><point>320 460</point></parameter></function></seed:tool_call>',
      ),
    ).toEqual({
      kind: 'located',
      target: '<point>320 460</point>',
    });
  });

  it('parses the not_found tool call through the tool call parser', () => {
    expect(
      parseElementResponse(
        '<seed:tool_call><function name="not_found"></function></seed:tool_call>',
      ),
    ).toEqual({ kind: 'not-found' });

    expect(
      parseElementResponse(
        'The target is not visible.\n<seed:tool_call>\n  <function name="not_found">\n  </function>\n</seed:tool_call>',
      ),
    ).toEqual({ kind: 'not-found' });
  });

  it('rejects responses that do not follow the click or not_found function protocol', () => {
    expect(() => parseElementResponse('No tool call')).toThrow(
      'requires exactly one click or not_found function',
    );
    expect(() => parseElementResponse('<not_found/>')).toThrow(
      'requires exactly one click or not_found function',
    );
    expect(() =>
      parseElementResponse('<function name="Input"></function>'),
    ).toThrow('requires a click function');
    expect(() =>
      parseElementResponse(
        '<parameter name="point" string="true">806 292</parameter>',
      ),
    ).toThrow('requires exactly one click or not_found function');
    expect(() => parseElementResponse('<point>123.4 567.8</point>')).toThrow(
      'requires exactly one click or not_found function',
    );
  });

  it('preserves the raw point parameter value', () => {
    expect(
      parseElementResponse(
        '<function name="click"><parameter name="point" string="true"><point>320 460</point><point>510 460</point></parameter></function>',
      ),
    ).toEqual({
      kind: 'located',
      target: '<point>320 460</point><point>510 460</point>',
    });
  });

  it('preserves the raw Seed tool call when its inner XML is malformed', () => {
    const response =
      '<seed:tool_call><function name="click"><parameter name="point" string="true"><point>320 460</point></function></seed:tool_call>';

    expect(parseElementResponse(response)).toEqual({
      kind: 'located',
      target: response,
    });
  });

  it('falls back to the raw Seed tool call when a malformed point attribute leaves the parameter empty', () => {
    const response =
      '<seed:tool_call><function name="click"><parameter name="point" point="586 557</point></parameter></function></seed:tool_call>';

    expect(parseElementResponse(response)).toEqual({
      kind: 'located',
      target: response,
    });
  });
});
