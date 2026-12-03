import type { Agent } from '@midscene/core';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent/test';
import { createJevClient } from '@midscene/core/ai-model';
import { z } from '@midscene/test';

const inputSchema = z.strictObject({
  task: z.string().min(1),
});

export const verifyTodo: AgentTestRunnerNodeDefinition<
  z.infer<typeof inputSchema>
> = {
  name: 'todo.verifyCompleted',
  description: 'Verify TodoMVC completion with Jev and record the decision.',
  inputSchema,
  async execute(host, input, { signal }) {
    const agent = host as Agent;
    signal.throwIfAborted();
    const client = createJevClient();
    const image = await agent.interface.screenshotBase64();
    const decision = await client.decide(
      {
        state: { task: input.task },
        images: { current: image },
        questions: {
          completion: {
            type: 'choice',
            instructions:
              'Is the item named task visible and marked completed in current?',
            criteria: {
              confirmed:
                'The named todo is visible with its checkbox checked and text struck through.',
              missing:
                'The todo is absent, active, different, or its completion is uncertain.',
            },
          },
        },
      },
      { signal },
    );
    await agent.recordToReport('Jev TodoMVC completion decision', {
      content: JSON.stringify({
        task: input.task,
        model: decision.model,
        answers: decision.answers,
        usage: decision.usage,
      }),
      screenshots: [{ base64: decision.preparedImages.current.imageBase64 }],
    });
    signal.throwIfAborted();
    const answer = decision.answers.completion;
    if (answer.type !== 'choice' || answer.choice !== 'confirmed')
      throw new Error('Jev did not confirm the completed todo.');
    return {
      summary: 'Todo completion confirmed',
      data: { answers: decision.answers },
    };
  },
};
