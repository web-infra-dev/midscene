import type { StandardLocateProtocol } from '../../model-adapter/locate-protocol';
import type { LocateResultPromptSpec } from '../../shared/model-locate-result';
import { parseDoubaoLocateOutput } from './locate-output-parser';
import {
  assertPointLocatePromptSpec,
  buildClickFunctionDefinition,
  buildClickToolCallExample,
  notFoundFunctionDefinition,
  notFoundToolCallExample,
} from './locate-shared';

const clickFunctionDefinition = buildClickFunctionDefinition();

const clickToolCallExample = buildClickToolCallExample({ point: 'x y' });

const buildElementResponseInstructions = (
  locatePromptSpec: LocateResultPromptSpec,
) => {
  assertPointLocatePromptSpec(locatePromptSpec);

  return `## Function Definition

- You have access to the following two functions:
${JSON.stringify(clickFunctionDefinition)}
${JSON.stringify(notFoundFunctionDefinition)}

- If the requested element is absent or not visible, return only ${notFoundToolCallExample}. Do not guess coordinates or click a different element.
- If the requested element is visible, use the following structure without any suffix:

${clickToolCallExample}

## Important Notes
- For a click, use the exact XML structure shown above, including the <parameter name="point" string="true"> wrapper.
- Use integer coordinates following this definition: ${locatePromptSpec.resultValueDescription} The origin is the top-left of the full screenshot.

When no element is found:
${notFoundToolCallExample}
`;
};

export const doubaoElementProtocol: StandardLocateProtocol = {
  systemPromptIntroduction: [
    '## Role:',
    'You are a GUI click grounding agent.',
    '',
    '## Objective:',
    "- Identify elements in screenshots that match the user's description.",
    "- Provide the coordinates of the element that matches the user's description.",
  ].join('\n'),
  buildResponseInstructions: buildElementResponseInstructions,
  buildUserPrompt: (targetElementDescription: string) =>
    `Find: ${targetElementDescription}`,
  expectedJsonObjectResponse: false,
  parseRawResponse: parseDoubaoLocateOutput,
};
