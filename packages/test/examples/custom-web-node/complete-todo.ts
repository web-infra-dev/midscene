import type { Agent } from '@midscene/core';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent/test';
import { z } from '@midscene/test';

const inputSchema = z.strictObject({
  task: z.string().min(1),
});

// This is an ordinary custom Node, not an aiAct script attachment.
export const completeTodo: AgentTestRunnerNodeDefinition<
  z.infer<typeof inputSchema>
> = {
  name: 'todo.complete',
  description: 'Add and complete a TodoMVC item through ActionSpace.',
  inputSchema,
  async execute(host, input, { signal }) {
    const agent = host as Agent;
    signal.throwIfAborted();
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
    await agent.callActionInActionSpace('Input', { value: input.task }, signal);
    await agent.callActionInActionSpace(
      'KeyboardPress',
      { keyName: 'Enter' },
      signal,
    );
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
    return { summary: 'Todo added and marked complete' };
  },
};
