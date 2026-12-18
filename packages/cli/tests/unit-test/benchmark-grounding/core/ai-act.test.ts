import { runTestcase } from '@/benchmark-grounding/core/runner';
import type { ModelCallConfig } from '@/benchmark-grounding/core/schemas';
import { afterEach, expect, it, rs } from '@rstest/core';
import { fixture } from '../fixture';

const model: ModelCallConfig = {
  name: 'test-model',
  family: 'doubao-seed',
  baseUrl: 'https://example.invalid/v1',
  apiKey: 'test-key',
};

const completion = (content: string) =>
  Response.json({
    model: model.name,
    choices: [
      { message: { role: 'assistant', content }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
  });
const tap = (point: string) =>
  `<seed:tool_call><function name="Tap"><parameter name="locate" string="true"><prompt>the target</prompt>${point}</parameter></function></seed:tool_call>`;

afterEach(() => {
  rs.restoreAllMocks();
});

it.each([
  [
    '<seed:tool_call><function name="click"><parameter name="point" string="true"><point>500 500</point></parameter></function></seed:tool_call>',
    'POINT',
  ],
  [
    '<seed:tool_call><function name="not_found"></function></seed:tool_call>',
    'REFUSAL',
  ],
  ['The target does not exist.', 'ERROR'],
])('scores a default aiLocate response of %s as %s', async (content, type) => {
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(completion(content))
    .mockRejectedValue(new Error('Unexpected request'));
  const testcase =
    type === 'POINT'
      ? fixture()
      : fixture('refusal', { groundTruth: 'REFUSAL' });

  const result = await runTestcase({ testcase, model });

  expect(fetch).toHaveBeenCalledTimes(1);
  const request = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(request.messages[1]).toMatchObject({
    role: 'user',
    content: [
      { type: 'text', text: 'Find: Locate the target' },
      { type: 'image_url' },
    ],
  });
  expect(result.output).toMatchObject({ type, correct: type !== 'ERROR' });
});

it('scores a resolved Tap through the real aiAct pipeline without replanning', async () => {
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(completion(tap('<point>500 500</point>')))
    .mockRejectedValue(new Error('Unexpected request'));

  const result = await runTestcase({
    testcase: fixture(),
    model,
    locateMode: 'aiAct',
  });

  expect(fetch).toHaveBeenCalledTimes(1);
  const request = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(request.messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: expect.arrayContaining([
          expect.objectContaining({
            type: 'text',
            text: `<CONTEXT>
If no element in the current screenshot matches the instruction, do not guess where to tap or substitute a similar element. Mark the task as unsuccessful and end it. Use only target_absent as the reason for ending the task, without any additional explanation.
</CONTEXT>
<user_instruction>Tap the element described by the following instruction once:
Locate the target</user_instruction>`,
          }),
        ]),
      }),
    ]),
  );
  expect(result.output).toMatchObject({ type: 'POINT', correct: true });
  expect(result.profiling).toMatchObject({ calls: 1, totalTokens: 8 });
});

it.each([
  ['<complete success="false">target_absent</complete>', 'REFUSAL'],
  ['<complete success="false">The target does not exist.</complete>', 'ERROR'],
  ['<complete success="false">target_absent: no button.</complete>', 'ERROR'],
  ['<complete success="false">not_found</complete>', 'ERROR'],
  ['<complete success="true">target_absent</complete>', 'ERROR'],
  ['<error>target_absent</error>', 'ERROR'],
  [
    '<complete success="false">target_absent</complete><error>Failed to load.</error>',
    'ERROR',
  ],
])('scores a planner response of %s as %s', async (content, type) => {
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(completion(content))
    .mockRejectedValue(new Error('Unexpected request'));

  const result = await runTestcase({
    testcase: fixture('refusal', { groundTruth: 'REFUSAL' }),
    model,
    locateMode: 'aiAct',
  });

  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.output).toMatchObject({ type, correct: type === 'REFUSAL' });
});
