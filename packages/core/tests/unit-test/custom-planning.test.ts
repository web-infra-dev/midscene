import { getModelAdapter } from '@/ai-model/models';
import { ConversationHistory } from '@/ai-model/workflows/planning/conversation-history';
import { buildCustomPlanningMessages } from '@/ai-model/workflows/planning/custom-planning';
import type { PlanOptions } from '@/ai-model/workflows/planning/types';
import { describe, expect, it } from '@rstest/core';

function createPlanOptions(
  conversationHistory = new ConversationHistory(),
): PlanOptions {
  return {
    uiContext: {
      screenshot: {
        base64: 'data:image/png;base64,SCREENSHOT==',
      } as any,
      shotSize: {
        width: 1000,
        height: 800,
      },
      shrunkShotToLogicalRatio: 1,
    },
    actionSpace: [],
    modelRuntime: {
      adapter: getModelAdapter(),
      config: {
        modelName: 'test-model',
        modelDescription: 'test-model',
        intent: 'planning',
        slot: 'planning',
      },
    } as any,
    conversationHistory,
    includeLocateInPlanning: true,
    effort: 'balance',
  };
}

describe('custom planning messages', () => {
  it('includes only current dimensions in the transient instruction, never history', () => {
    const options = createPlanOptions();
    options.modelRuntime.adapter = getModelAdapter('minimax');
    const config = {
      systemPromptPlacement: 'system-message' as const,
      buildSystemPrompt: () => 'system',
      historyImageLimit: 2,
    };
    const input = {
      userInstruction: { text: 'click save', referenceImages: [] },
      options,
    };
    expect(
      JSON.stringify(buildCustomPlanningMessages(input, config)),
    ).toContain('1000 pixels wide and 800 pixels high');
    options.uiContext.shotSize = { width: 600, height: 400 };
    const messages = JSON.stringify(buildCustomPlanningMessages(input, config));
    expect(messages).toContain('600 pixels wide and 400 pixels high');
    expect(messages).not.toContain('1000 pixels wide');
    expect(
      JSON.stringify(options.conversationHistory.snapshot()),
    ).not.toContain('pixels wide');
  });

  it('consumes pending feedback in the latest screenshot message', async () => {
    const conversationHistory = new ConversationHistory();
    conversationHistory.pendingFeedbackMessage =
      'Current time: 2026-06-16 19:35:17 (YYYY-MM-DD HH:mm:ss)';

    const messages = await buildCustomPlanningMessages(
      {
        userInstruction: {
          text: 'click save',
          referenceImages: [],
        },
        options: createPlanOptions(conversationHistory),
      },
      {
        systemPromptPlacement: 'system-message',
        buildSystemPrompt: () => 'system prompt',
        historyImageLimit: 1,
      },
    );

    expect(conversationHistory.pendingFeedbackMessage).toBe('');
    expect(messages.at(-2)).toMatchObject({
      type: 'input-message',
      message: expect.objectContaining({
        role: 'user',
        content: [
          expect.objectContaining({
            type: 'text',
            text: expect.stringContaining(
              'Current time: 2026-06-16 19:35:17 (YYYY-MM-DD HH:mm:ss). The previous action has been executed',
            ),
          }),
        ],
      }),
    });
    expect(messages.at(-1)).toMatchObject({
      type: 'input-message',
      message: expect.objectContaining({
        role: 'user',
        content: [
          expect.objectContaining({
            type: 'image',
            url: 'data:image/png;base64,SCREENSHOT==',
          }),
        ],
      }),
    });
  });
});
