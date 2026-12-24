import { parseXMLPlanningResponse } from '@/ai-model/workflows/planning';
import { describe, expect, it } from '@rstest/core';

describe('parseXMLPlanningResponse', () => {
  it.each([
    ['true', true],
    ['True', true],
    ['TRUE', true],
    ['false', false],
    ['False', false],
    ['FALSE', false],
  ])('parses completion success %s as %s', (success, expected) => {
    const { parsed } = parseXMLPlanningResponse(
      `<complete success="${success}">target_absent</complete>`,
      ['action-type', 'action-param-json'],
      { includeThought: true },
    );

    expect(parsed).toMatchObject({
      finalizeSuccess: expected,
      finalizeMessage: 'target_absent',
    });
  });

  it('extracts the continuous content between the protocol boundary tags', () => {
    const xml = `<planning>Choose the next action</planning>
<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"Submit"}}</action-param-json>
<memory>Keep this outside the action output</memory>`;

    expect(
      parseXMLPlanningResponse(xml, ['action-type', 'action-param-json'], {
        includeThought: true,
      }).rawActionOutput,
    ).toBe(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"Submit"}}</action-param-json>`);
  });
});
