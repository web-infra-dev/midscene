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

You have access to two functions:

1. If the requested element is visible, call \`click\` without any suffix:
Function:
${JSON.stringify(clickFunctionDefinition)}
Example:
${clickToolCallExample}

2. If the requested element is absent or not visible, call \`not_found\` without any suffix. Do not guess coordinates or click a different element:
Function:
${JSON.stringify(notFoundFunctionDefinition)}
Example:
${notFoundToolCallExample}

## Important Notes
- For a click, use the exact XML structure shown above, including the <parameter name="point" string="true"> wrapper.
- Use integer coordinates following this definition: ${locatePromptSpec.resultValueDescription} The origin is the top-left of the full screenshot.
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
    `## User Instruction: What element matches the following task: ${targetElementDescription}`,
  expectedJsonObjectResponse: false,
  parseRawResponse: parseDoubaoLocateOutput,
};
