import type { Agent } from '@midscene/core';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent/test';
import { createJevClient } from '@midscene/core/ai-model';
import { z } from '@midscene/test';

const inputSchema = z.strictObject({
  receipt: z.string().min(1),
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
});

// This is an ordinary custom Node, not an aiAct script attachment.
export const saveDraft: AgentTestRunnerNodeDefinition<
  z.infer<typeof inputSchema>
> = {
  name: 'draft.save',
  description:
    'Save through ActionSpace, then judge and record the receipt with Jev.',
  inputSchema,
  async execute(host, input, { signal }) {
    const agent = host as Agent;
    signal.throwIfAborted();
    const client = createJevClient(); // Validate configuration before the action.
    // Coordinates belong to the current platform, not a shared device layout.
    await agent.callActionInActionSpace(
      'Tap',
      {
        locate: {
          locatedPixelResult: { center: [input.x, input.y] },
          cacheable: false,
        },
      },
      signal,
    );
    signal.throwIfAborted();
    const image = await agent.interface.screenshotBase64();
    signal.throwIfAborted();
    const decision = await client.decide(
      {
        state: { expectedReceipt: input.receipt },
        images: { current: image },
        questions: {
          receipt: {
            type: 'choice',
            instructions: 'Does current show the expectedReceipt?',
            criteria: {
              confirmed: 'The expected receipt is clearly visible.',
              missing: 'The receipt is absent, different, or uncertain.',
            },
          },
        },
      },
      { signal },
    );
    await agent.recordToReport('Jev receipt decision', {
      content: JSON.stringify({
        expectedReceipt: input.receipt,
        model: decision.model,
        answers: decision.answers,
        usage: decision.usage,
      }),
      screenshots: [{ base64: decision.preparedImages.current.imageBase64 }],
    });
    signal.throwIfAborted();
    const answer = decision.answers.receipt;
    if (answer.type !== 'choice' || answer.choice !== 'confirmed')
      throw new Error('Jev did not confirm the receipt.');
    return {
      summary: 'Draft saved and receipt confirmed',
      data: { answers: decision.answers },
    };
  },
};
