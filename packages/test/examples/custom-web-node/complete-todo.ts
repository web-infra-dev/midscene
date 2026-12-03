import type { Agent } from '@midscene/core';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent/test';
import { createJevClient } from '@midscene/core/ai-model';
import { z } from '@midscene/test';

const inputSchema = z.strictObject({
  task: z.string().min(1),
});

// This is an ordinary custom Node, not an aiAct script attachment.
export const completeTodo: AgentTestRunnerNodeDefinition<
  z.infer<typeof inputSchema>
> = {
  name: 'todo.complete',
  description:
    'Add and complete a TodoMVC item through ActionSpace, then judge it with Jev.',
  inputSchema,
  async execute(host, input, { signal }) {
    const agent = host as Agent;
    signal.throwIfAborted();
    const client = createJevClient(); // Validate configuration before the action.
    // XPath is a Web targeting hint; ActionSpace still owns action execution.
    // Escape both quote styles so task text cannot change the XPath expression.
    const taskLiteral = `concat('', ${input.task
      .split("'")
      .map((part) => `'${part}'`)
      .join(', "\'", ')})`;
    await agent.callActionInActionSpace(
      'Tap',
      {
        locate: {
          prompt: 'The new todo input',
          xpath:
            '//input[contains(concat(" ", normalize-space(@class), " "), " new-todo ")]',
          cacheable: false,
        },
      },
      signal,
    );
    signal.throwIfAborted();
    await agent.callActionInActionSpace('Input', { value: input.task }, signal);
    signal.throwIfAborted();
    await agent.callActionInActionSpace(
      'KeyboardPress',
      { keyName: 'Enter' },
      signal,
    );
    signal.throwIfAborted();
    await agent.callActionInActionSpace(
      'Tap',
      {
        locate: {
          prompt: `The completion checkbox for ${input.task}`,
          xpath: `//li[.//label[text()=${taskLiteral}]]//input[@type="checkbox"]`,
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
      summary: 'Todo added and completion confirmed',
      data: { answers: decision.answers },
    };
  },
};
