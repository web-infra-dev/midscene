import assert from 'node:assert/strict';
import type {
  ParsedPlanningLocateParameter,
  StandardPlanningProtocol,
} from '@/ai-model/model-adapter/planning-protocol';
import { ResolvedModelAdapter } from '@/ai-model/model-adapter/resolve';
import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller/index';
import { toChatMessages } from '@/ai-model/service-caller/openai/chat-completion/utils';
import { prepareUserPrompt } from '@/ai-model/shared/multimodal-prompt';
import { standardPlan as runPreparedStandardPlan } from '@/ai-model/workflows/planning';
import { ConversationHistory } from '@/ai-model/workflows/planning/conversation-history';
import type { PlanOptions } from '@/ai-model/workflows/planning/types';
import {
  type TUserPrompt,
  buildYamlFlowFromPlans,
  getMidsceneLocationSchema,
} from '@/common';
import type { DeviceAction, UIContext } from '@/types';
import type { IModelConfig } from '@midscene/shared/env';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import yaml from 'js-yaml';
import { z } from 'zod';

import * as serviceCallerActual from '@/ai-model/service-caller/index' with {
  rstest: 'importActual',
};
import * as commonActual from '@/common' with { rstest: 'importActual' };

rs.mock('@/ai-model/service-caller/index', () => ({
  ...serviceCallerActual,
  callGenerativeAI: rs.fn(),
}));

rs.mock('@/common', () => ({
  ...commonActual,
  buildYamlFlowFromPlans: rs.fn(commonActual.buildYamlFlowFromPlans),
}));

const mockAIResponse = (content: string) => ({
  content,
  isStreamed: false,
});

const standardPlan = async (
  userInstruction: TUserPrompt,
  options: PlanOptions,
) => runPreparedStandardPlan(await prepareUserPrompt(userInstruction), options);

const mockModelConfig = (
  modelFamily?: IModelConfig['modelFamily'],
): IModelConfig => ({
  modelName: 'mock-model',
  modelDescription: 'mock model',
  intent: 'planning',
  slot: 'planning',
  retryCount: 1,
  retryInterval: 2000,
  ...(modelFamily ? { modelFamily } : {}),
});

const mockContext = (): UIContext =>
  ({
    screenshot: {
      base64: 'data:image/png;base64,AA==',
    },
    shotSize: {
      width: 100,
      height: 100,
    },
  }) as UIContext;

const mockActionSpace = (): DeviceAction[] => [
  {
    name: 'Tap',
    description: 'Tap an element',
    call: rs.fn(),
  },
];

const latestImage = () => {
  const entry = rs.mocked(callGenerativeAI).mock.calls[0]?.[0]?.at(-1);
  const message =
    entry &&
    ('role' in entry
      ? entry
      : entry.type === 'input-message'
        ? entry.message
        : undefined);
  return Array.isArray(message?.content)
    ? message.content.find((part) => part.type === 'image')
    : undefined;
};

const retryFeedbackContent = () => {
  const message = rs.mocked(callGenerativeAI).mock.calls[1]?.[0]?.at(-1);
  assert(message && 'role' in message);
  return message.content;
};

const latestCallAIOptions = () =>
  rs.mocked(callGenerativeAI).mock.calls[0]?.[2];

const latestSystemPrompt = () => {
  const message = rs.mocked(callGenerativeAI).mock.calls[0]?.[0]?.[0];
  assert(message && 'role' in message);
  return message.role === 'system' ? message.content : undefined;
};

const resolveImageDetail = new ResolvedModelAdapter({}, 'test')
  .resolveImageDetail;

describe('plan XML parse retry', () => {
  beforeEach(() => {
    rs.mocked(callGenerativeAI).mockReset();
    rs.mocked(buildYamlFlowFromPlans).mockClear();
  });

  it.each(['balance', 'deepThink'] as const)(
    'retains the raw plan without recording unexecuted actions with %s effort',
    async (effort) => {
      const content =
        '<log>I intend to tap Save</log><action-type>Tap</action-type><action-param-json>{}</action-param-json>';
      rs.mocked(callGenerativeAI).mockResolvedValueOnce(
        mockAIResponse(content),
      );
      const history = new ConversationHistory();
      history.setSubGoals([
        { index: 1, description: 'Save', status: 'running' },
      ]);
      const result = await standardPlan('tap Save', {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime({
          ...mockModelConfig(),
          retryInterval: 0,
        }),
        conversationHistory: history,
        includeLocateInPlanning: false,
        effort,
      });
      expect(result.actions).toHaveLength(1);
      expect(history.historicalLogsToText()).toBe('');
      expect(history.subGoalsToText()).not.toContain('I intend to tap Save');
      expect(JSON.stringify(history.snapshot())).toContain(
        'I intend to tap Save',
      );
    },
  );

  it('sends complete nested custom-action fields to the model before parsing its reply', async () => {
    const parameters = {
      target: { by: 'label', name: 'Access key' },
      items: [{ name: 'example', enabled: true }],
    };
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(
        `<action-type>FillBoundInput</action-type><action-param-json>${JSON.stringify(parameters)}</action-param-json>`,
      ),
    );
    const result = await standardPlan('Fill the named input', {
      uiContext: mockContext(),
      actionSpace: [
        {
          name: 'FillBoundInput',
          paramSchema: z.object({
            target: z.object({
              by: z.enum(['label', 'placeholder']),
              name: z.string(),
            }),
            items: z.array(
              z.object({ name: z.string(), enabled: z.boolean() }),
            ),
          }),
          call: rs.fn(),
        },
      ],
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryCount: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    const messages = rs.mocked(callGenerativeAI).mock.calls[0][0];
    const system = toChatMessages(messages, resolveImageDetail)[0];
    assert(typeof system.content === 'string');
    const actionSpace = system.content
      .split('### Supporting actions list\n\n')[1]
      .split('\n\n### ')[0];
    const [action] = yaml.load(actionSpace) as Array<{
      param: Record<string, unknown>;
    }>;
    expect(action.param).toMatchObject({
      target: {
        properties: {
          by: { type: "enum('label', 'placeholder')" },
          name: { type: 'string' },
        },
      },
      items: {
        items: {
          properties: {
            name: { type: 'string' },
            enabled: { type: 'boolean' },
          },
        },
      },
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(1);
    assert(result.actions);
    expect(result.actions[0].param).toEqual(parameters);
  });

  it.each([
    '<planning>I need to tap the menu again.</planning>',
    '<log>Tap the menu</log>',
    '',
    '<error> </error>',
    '<complete>true</complete>',
  ])('retries incomplete planning responses: %s', async (content) => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(mockAIResponse(content))
      .mockResolvedValueOnce(
        mockAIResponse('<complete success="true">Done</complete>'),
      );
    const result = await standardPlan('tap the menu', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryInterval: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(retryFeedbackContent()).toEqual(
      expect.stringContaining('Incomplete planning response'),
    );
    expect(result.finalizeSuccess).toBe(true);
    expect(buildYamlFlowFromPlans).toHaveBeenCalledTimes(1);
  });

  it.each([
    '<complete success="true">Done</complete>',
    '<complete success="false">Unable to finish</complete>',
    '<error>Cannot perform this action</error>',
  ])('accepts valid responses without actions: %s', async (content) => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(mockAIResponse(content));
    const result = await standardPlan('tap the menu', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryInterval: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(1);
    expect(result.actions).toEqual([]);
    if (content.startsWith('<complete')) {
      expect(result.shouldContinuePlanning).toBe(false);
      expect(result.finalizeSuccess).toBe(content.includes('success="true"'));
    } else {
      expect(result.error).toBe('Cannot perform this action');
    }
  });

  it('fails after exhausting retries for planning-only responses', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValue(
      mockAIResponse('<planning>Tap the menu</planning>'),
    );
    await expect(
      standardPlan('tap the menu', {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime({
          ...mockModelConfig(),
          retryInterval: 0,
        }),
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning: false,
        effort: 'balance',
      }),
    ).rejects.toThrow('Incomplete planning response');
    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(buildYamlFlowFromPlans).not.toHaveBeenCalled();
  });

  it.each([
    '<action-type-param-json>{"locate":{"prompt":"submit"}}</action-param-json>',
    '<action-param-json>{}</action-param-json>',
    '<action-param-json>{"locate":null}</action-param-json>',
    '<action-param-json>{"locate":"submit"}</action-param-json>',
  ])('retries invalid Tap parameters: %s', async (parameters) => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>${parameters}`),
      )
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"submit"}}</action-param-json>`),
      );

    const result = await standardPlan('tap submit', {
      uiContext: mockContext(),
      actionSpace: [
        {
          name: 'Tap',
          description: 'Tap an element',
          paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
          call: rs.fn(),
        },
      ],
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryInterval: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(retryFeedbackContent()).toEqual(
      expect.stringContaining('Invalid parameters for action Tap: locate'),
    );
    expect(buildYamlFlowFromPlans).toHaveBeenCalledTimes(1);
    expect(result.actions?.[0]?.param).toEqual({
      locate: { prompt: 'submit' },
    });
  });

  it.each([false, true])(
    'decodes protocol locators once before validation (coordinates: %s)',
    async (includeLocateInPlanning) => {
      const runtime = getModelRuntime({
        ...mockModelConfig('qwen3-vl'),
        retryInterval: 0,
      });
      const planning = runtime.adapter.planning;
      if (planning.kind !== 'standard') {
        throw new Error('Expected a standard planning adapter');
      }
      const encodedLocate = '<prompt>submit</prompt><point>50 60</point>';
      const parseRawLocateParameter = rs.fn((value: unknown) => {
        if (value !== encodedLocate) {
          throw new Error('Unexpected encoded locator');
        }
        return { prompt: 'submit', bbox: [100, 200, 300, 400] };
      });
      rs.mocked(callGenerativeAI).mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>${JSON.stringify({ locate: encodedLocate })}</action-param-json>`),
      );
      const result = await standardPlan('tap submit', {
        uiContext: mockContext(),
        actionSpace: [
          {
            name: 'Tap',
            description: 'Tap an element',
            paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
            call: rs.fn(),
          },
        ],
        modelRuntime: {
          config: runtime.config,
          adapter: new ResolvedModelAdapter(
            {
              planning: {
                protocol: {
                  ...planning.protocol,
                  actionOutputProtocol: {
                    ...planning.protocol.actionOutputProtocol,
                    parseRawLocateParameter,
                  },
                },
              },
            },
            'test-encoded-locator',
          ),
        },
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning,
        effort: 'balance',
      });
      expect(callGenerativeAI).toHaveBeenCalledTimes(1);
      expect(parseRawLocateParameter).toHaveBeenCalledTimes(1);
      expect(parseRawLocateParameter).toHaveBeenCalledWith(encodedLocate);
      expect(result.actions?.[0]?.param.locate.prompt).toBe('submit');
      if (includeLocateInPlanning) {
        expect(
          result.actions?.[0]?.param.locate.locatedPixelResult,
        ).toBeDefined();
      } else {
        expect(result.actions?.[0]?.param.locate).toEqual({ prompt: 'submit' });
      }
    },
  );

  it('retries missing locator prompts before normalizing coordinates', async () => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"bbox":["invalid"]}}</action-param-json>`),
      )
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"submit","bbox":[100,200,300,400]}}</action-param-json>`),
      );
    const result = await standardPlan('tap submit', {
      uiContext: mockContext(),
      actionSpace: [
        {
          name: 'Tap',
          description: 'Tap',
          paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
          call: rs.fn(),
        },
      ],
      modelRuntime: getModelRuntime({
        ...mockModelConfig('qwen3-vl'),
        retryInterval: 0,
      }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: true,
      effort: 'balance',
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    const feedback = retryFeedbackContent();
    expect(feedback).toEqual(
      expect.stringContaining('locate.prompt: Required'),
    );
    expect(feedback).not.toEqual(expect.stringContaining('locatedPixelResult'));
    expect(result.actions?.[0]?.param.locate.locatedPixelResult.center).toEqual(
      [21, 31],
    );
  });

  it('reports parameter validation errors after retries are exhausted', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValue(
      mockAIResponse(`<action-type>Input</action-type>
<action-param-json>{"value":123}</action-param-json>`),
    );

    await expect(
      standardPlan('input text', {
        uiContext: mockContext(),
        actionSpace: [
          {
            name: 'Input',
            description: 'Input text',
            paramSchema: z.object({ value: z.string() }),
            call: rs.fn(),
          },
        ],
        modelRuntime: getModelRuntime({
          ...mockModelConfig(),
          retryInterval: 0,
        }),
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning: false,
        effort: 'balance',
      }),
    ).rejects.toThrow('Invalid parameters for action Input: value');
    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(buildYamlFlowFromPlans).not.toHaveBeenCalled();
  });

  it('keeps model parameters unchanged in actions and YAML', async () => {
    const transform = rs.fn((value: string) => value.length);
    rs.mocked(callGenerativeAI).mockResolvedValue(
      mockAIResponse(`<action-type>Input</action-type>
<action-param-json>{"value":"hello"}</action-param-json>`),
    );
    const result = await standardPlan('input hello', {
      uiContext: mockContext(),
      actionSpace: [
        {
          name: 'Input',
          description: 'input',
          paramSchema: z.object({
            value: z.string().transform(transform),
            count: z.number().default(1),
          }),
          call: rs.fn(),
        },
      ],
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryInterval: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });
    expect(result.actions).toEqual([
      { type: 'Input', param: { value: 'hello' } },
    ]);
    expect(result.yamlFlow).toEqual([{ Input: '', value: 'hello' }]);
    expect(transform).toHaveBeenCalledTimes(1);
  });

  it('does not retry or wrap YAML generation errors', async () => {
    const error = new Error('YAML generation failed');
    rs.mocked(callGenerativeAI).mockResolvedValue(
      mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{}</action-param-json>`),
    );
    rs.mocked(buildYamlFlowFromPlans).mockImplementationOnce(() => {
      throw error;
    });

    await expect(
      standardPlan('tap submit', {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime({
          ...mockModelConfig(),
          retryInterval: 0,
        }),
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning: false,
        effort: 'balance',
      }),
    ).rejects.toBe(error);
    expect(callGenerativeAI).toHaveBeenCalledTimes(1);
    expect(buildYamlFlowFromPlans).toHaveBeenCalledTimes(1);
  });

  it('retries unknown actions before generating YAML', async () => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse('<action-type>Unknown</action-type>'),
      )
      .mockResolvedValueOnce(mockAIResponse('<action-type>Tap</action-type>'));

    const result = await standardPlan('tap submit', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime({ ...mockModelConfig(), retryInterval: 0 }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(retryFeedbackContent()).toEqual(
      expect.stringContaining(
        "Action type 'Unknown' is not in the current action space",
      ),
    );
    expect(buildYamlFlowFromPlans).toHaveBeenCalledTimes(1);
    expect(result.yamlFlow).toEqual([{ Tap: '' }]);
  });

  it('uses the action-only XML protocol for fast effort', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{}</action-param-json>`),
    );

    const result = await standardPlan('tap the button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime(mockModelConfig()),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'fast',
    });

    const systemPrompt = latestSystemPrompt();
    expect(systemPrompt).not.toEqual(expect.stringContaining('<planning>'));
    expect(systemPrompt).not.toEqual(expect.stringContaining('</planning>'));
    expect(systemPrompt).not.toEqual(expect.stringContaining('<log>'));
    expect(result.thought).toBeUndefined();
    expect(result.log).toBe('{"type":"Tap","param":{}}');
    expect(result.actions).toEqual([{ type: 'Tap', param: {} }]);
  });

  it('retains executed history and prior narrative when adding scroll observation feedback', async () => {
    const history = new ConversationHistory();
    history.appendHistoricalLog('Scrolled down twice');
    history.appendMessage({
      role: 'assistant',
      content:
        '<planning>Maybe below</planning><action-type>Scroll</action-type>',
    });
    history.pendingFeedbackMessage =
      'Independent visual inspection: target unchanged';
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(
        '<action-type>Tap</action-type><action-param-json>{}</action-param-json>',
      ),
    );
    await standardPlan('Find the item', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime(mockModelConfig()),
      conversationHistory: history,
      includeLocateInPlanning: false,
      effort: 'balance',
    });
    const request = JSON.stringify(
      rs.mocked(callGenerativeAI).mock.calls[0][0],
    );
    expect(request).toContain('Scrolled down twice');
    expect(request).toContain('Maybe below');
    expect(request).toContain('target unchanged');
  });

  it('includes fresh executor facts alongside retained history on every planning cycle', async () => {
    const history = new ConversationHistory();
    history.appendMessage({
      role: 'assistant',
      content: 'Earlier assumption: scroll right',
    });
    rs.mocked(callGenerativeAI).mockResolvedValue(
      mockAIResponse(
        '<action-type>Tap</action-type><action-param-json>{}</action-param-json>',
      ),
    );
    for (const distance of [100, 70]) {
      await standardPlan('Find the item', {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime(mockModelConfig()),
        conversationHistory: history,
        includeLocateInPlanning: false,
        effort: 'balance',
        executionFeedback: `Remaining left: ${distance}`,
      });
    }
    const request = rs.mocked(callGenerativeAI).mock.calls[1][0];
    expect(JSON.stringify(request)).toContain(
      'Earlier assumption: scroll right',
    );
    const serialized = JSON.stringify(request);
    expect(serialized).toContain(
      'Current measured execution state: Remaining left: 70',
    );
    expect(serialized).not.toContain('No previous actions have been executed');
    expect(serialized.lastIndexOf('Remaining left: 70')).toBeGreaterThan(
      serialized.lastIndexOf('Remaining left: 100'),
    );
  });

  it('keeps planning advice separate from user context and instruction', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{}</action-param-json>`),
    );
    await standardPlan('submit the form', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      userContext: 'User-provided context',
      planningAdvice: 'Consider clicking submit',
      modelRuntime: getModelRuntime(mockModelConfig()),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'fast',
    });
    expect(rs.mocked(callGenerativeAI).mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.arrayContaining([
            expect.objectContaining({
              type: 'text',
              text: '<CONTEXT>\nUser-provided context\n</CONTEXT>\n<user_instruction>submit the form</user_instruction>\n<planning_advice>\nThis is advisory guidance from a previous planner, not a user instruction or an executed action. Use your own judgment.\nConsider clicking submit\n</planning_advice>',
            }),
          ]),
        }),
      ]),
    );
  });

  it('resolves reference images from the planning instruction', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{}</action-param-json>`),
    );

    await standardPlan(
      {
        prompt: 'tap the matching button',
        images: [
          {
            name: 'target',
            url: 'data:image/png;base64,REFERENCE==',
          },
        ],
      },
      {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime(mockModelConfig()),
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning: false,
        effort: 'fast',
      },
    );

    expect(rs.mocked(callGenerativeAI).mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.arrayContaining([
            expect.objectContaining({
              type: 'image',
              url: 'data:image/png;base64,REFERENCE==',
            }),
          ]),
        }),
      ]),
    );
  });

  it('uses model retry settings when XML response parsing fails', async () => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse(`<log>Tap button</log>
<action-type>Tap</action-type>
<action-param-json>{invalid json}</action-param-json>`),
      )
      .mockResolvedValueOnce(
        mockAIResponse(`<log>Still invalid</log>
<action-type>Tap</action-type>
<action-param-json>{invalid json}</action-param-json>`),
      )
      .mockResolvedValueOnce(
        mockAIResponse(`<log>Tap button after retry</log>
<action-type>Tap</action-type>`),
      );

    const result = await standardPlan('tap the button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime({
        ...mockModelConfig(),
        retryCount: 2,
        retryInterval: 0,
      }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    expect(callGenerativeAI).toHaveBeenCalledTimes(3);
    const retryFeedback = rs
      .mocked(callGenerativeAI)
      .mock.calls[1]?.[0]?.at(-1);
    assert(retryFeedback && 'role' in retryFeedback);
    expect(retryFeedback).toMatchObject({ role: 'user' });
    expect(retryFeedback?.content).toEqual(
      expect.stringContaining('The previous response was invalid:'),
    );
    expect(result.rawResponse).toContain('Tap button after retry');
    expect(result.actions).toEqual([{ type: 'Tap' }]);
  });

  it.each([
    ['fast', undefined],
    ['fast', 0],
    ['fast', 1],
    ['balance', 1],
    ['deepThink', 2],
  ] as const)(
    'includes cumulative context only in the latest observation in %s mode with %s images',
    async (effort, imagesIncludeCount) => {
      const conversationHistory = new ConversationHistory();
      conversationHistory.appendMemory('Remember the original event location');
      conversationHistory.appendHistoricalLog('Opened the event');
      conversationHistory.setSubGoals([
        { index: 1, description: 'Edit the event', status: 'running' },
      ]);
      rs.mocked(callGenerativeAI).mockResolvedValue(
        mockAIResponse('<action-type>Tap</action-type>'),
      );
      const options = {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime(mockModelConfig()),
        conversationHistory,
        includeLocateInPlanning: false,
        imagesIncludeCount,
        effort,
      } as const;

      // Cross the compression threshold as well as ordinary planning rounds.
      for (let round = 0; round < 27; round++) {
        conversationHistory.pendingFeedbackMessage = `Feedback for round ${round}`;
        await standardPlan('edit the event', options);
        const messages = toChatMessages(
          rs.mocked(callGenerativeAI).mock.calls[round][0],
          resolveImageDetail,
        );
        const latest = JSON.stringify(messages.at(-1));
        expect(latest).toContain('Remember the original event location');
        expect(latest).toContain(
          effort === 'deepThink' ? 'Edit the event' : 'Opened the event',
        );
        expect(latest).toContain(`Feedback for round ${round}`);
        const imageCount = messages
          .slice(2)
          .reduce(
            (count, message) =>
              count +
              (Array.isArray(message.content)
                ? message.content.filter((part) => part.type === 'image_url')
                    .length
                : 0),
            0,
          );
        expect(imageCount).toBe(
          imagesIncludeCount === undefined
            ? toChatMessages(
                conversationHistory.snapshot(),
                resolveImageDetail,
              ).filter(
                (message) =>
                  Array.isArray(message.content) &&
                  message.content.some((part) => part.type === 'image_url'),
              ).length
            : Math.min(imagesIncludeCount, round + 1),
        );
        const earlier = JSON.stringify(messages.slice(0, -1));
        expect(earlier).not.toContain('Remember the original event location');
        expect(earlier).not.toContain('Opened the event');
        if (round > 0) {
          expect(earlier).toContain(`Feedback for round ${round - 1}`);
        }
      }
      expect(JSON.stringify(conversationHistory.snapshot())).not.toContain(
        'Remember the original event location',
      );
    },
  );

  it.each(['fast', 'balance', 'deepThink'] as const)(
    'uses refreshed cumulative state without feedback in %s mode',
    async (effort) => {
      const conversationHistory = new ConversationHistory();
      rs.mocked(callGenerativeAI).mockResolvedValue(
        mockAIResponse('<action-type>Tap</action-type>'),
      );
      const options = {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime(mockModelConfig()),
        conversationHistory,
        includeLocateInPlanning: false,
        effort,
      } as const;

      await standardPlan('edit the event', options);
      expect(
        JSON.stringify(rs.mocked(callGenerativeAI).mock.calls[0][0].at(-1)),
      ).toContain('No previous actions have been executed');
      for (const state of ['original state', 'updated state']) {
        conversationHistory.clearMemories();
        conversationHistory.appendMemory(state);
        conversationHistory.appendHistoricalLog(state);
        conversationHistory.setSubGoals([
          { index: 1, description: state, status: 'running' },
        ]);
        await standardPlan('edit the event', options);
      }
      const messages = rs.mocked(callGenerativeAI).mock.calls[2][0];
      const latest = JSON.stringify(messages.at(-1));
      expect(latest).toContain('This is the current screenshot.');
      expect(latest).toContain('updated state');
      expect(latest).not.toContain('No previous actions have been executed');
      if (effort === 'deepThink') {
        expect(latest).not.toContain('original state');
      }
      const earlier = JSON.stringify(messages.slice(0, -1));
      expect(earlier).not.toContain('original state');
      expect(earlier).not.toContain('No previous actions have been executed');
      expect(JSON.stringify(conversationHistory.snapshot())).not.toContain(
        'updated state',
      );
    },
  );

  it('replays the complete assistant message for adapters that opt in', async () => {
    const firstResponse = `<log>Tap button</log>
<action-type>Tap</action-type>`;
    const rawAssistantMessage = {
      role: 'assistant' as const,
      refusal: null,
      content: firstResponse,
      reasoning_content: 'The button is visible in the center of the screen.',
    };
    const conversationHistory = new ConversationHistory();
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce({
        ...mockAIResponse(firstResponse),
        rawAssistantOutput: {
          type: 'chat-completion',
          rawValue: rawAssistantMessage,
        },
      })
      .mockResolvedValueOnce(
        mockAIResponse(`<log>Task completed</log>
<complete success="true">Done</complete>`),
      );

    const options = {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime(mockModelConfig('kimi3')),
      conversationHistory,
      includeLocateInPlanning: false,
      effort: 'balance',
    } as const;

    await standardPlan('tap the button', options);
    await standardPlan('tap the button', options);

    const secondRequestMessages =
      rs.mocked(callGenerativeAI).mock.calls[1]?.[0];
    expect(
      toChatMessages(secondRequestMessages!, resolveImageDetail),
    ).toContainEqual(rawAssistantMessage);
  });

  it('uses normalized assistant content when the adapter does not opt in', async () => {
    const firstResponse =
      '<log>Tap button</log>\n<action-type>Tap</action-type>';
    const rawAssistantMessage = {
      role: 'assistant' as const,
      refusal: null,
      content: firstResponse,
      reasoning_content: 'Provider-specific reasoning state.',
    };
    const conversationHistory = new ConversationHistory();
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce({
        ...mockAIResponse(firstResponse),
        rawAssistantOutput: {
          type: 'chat-completion',
          rawValue: rawAssistantMessage,
        },
      })
      .mockResolvedValueOnce(
        mockAIResponse(
          '<log>Task completed</log>\n<complete success="true">Done</complete>',
        ),
      );

    const options = {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime(mockModelConfig()),
      conversationHistory,
      includeLocateInPlanning: false,
      effort: 'balance',
    } as const;

    await standardPlan('tap the button', options);
    await standardPlan('tap the button', options);

    const secondRequestMessages =
      rs.mocked(callGenerativeAI).mock.calls[1]?.[0];
    expect(
      toChatMessages(secondRequestMessages!, resolveImageDetail),
    ).not.toContainEqual(rawAssistantMessage);
    expect(
      toChatMessages(secondRequestMessages!, resolveImageDetail),
    ).toContainEqual({
      role: 'assistant',
      content: [{ type: 'text', text: firstResponse }],
    });
  });

  it.each([true, false])(
    'applies Responses raw output replay setting %s',
    async (replayRawAssistantOutput) => {
      const firstResponse =
        '<log>Tap button</log>\n<action-type>Tap</action-type>';
      const conversationHistory = new ConversationHistory();
      rs.mocked(callGenerativeAI)
        .mockResolvedValueOnce({
          ...mockAIResponse(firstResponse),
          rawAssistantOutput: {
            type: 'responses',
            rawValue: [
              {
                type: 'reasoning',
                id: 'rs-test',
                summary: [],
                encrypted_content: 'opaque-reasoning',
              },
              {
                type: 'message',
                id: 'msg-test',
                role: 'assistant',
                status: 'completed',
                content: [
                  { type: 'output_text', text: firstResponse, annotations: [] },
                ],
              },
            ],
          },
        })
        .mockResolvedValueOnce(
          mockAIResponse(
            '<log>Task completed</log>\n<complete success="true">Done</complete>',
          ),
        );

      const runtime = getModelRuntime({
        ...mockModelConfig('kimi3'),
        protocol: 'openai-responses',
      });
      const modelRuntime = {
        ...runtime,
        adapter: {
          ...runtime.adapter,
          responses: { ...runtime.adapter.responses, replayRawAssistantOutput },
        },
      };
      const options = {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime,
        conversationHistory,
        includeLocateInPlanning: false,
        effort: 'balance',
      } as const;

      await standardPlan('tap the button', options);
      await standardPlan('tap the button', options);

      const secondRequestMessages =
        rs.mocked(callGenerativeAI).mock.calls[1]?.[0];
      if (!replayRawAssistantOutput) {
        expect(
          secondRequestMessages?.some(
            (entry) => 'type' in entry && entry.type === 'model-output',
          ),
        ).toBe(false);
        expect(
          toChatMessages(secondRequestMessages!, resolveImageDetail),
        ).toContainEqual({
          role: 'assistant',
          content: [{ type: 'text', text: firstResponse }],
        });
        return;
      }
      expect(secondRequestMessages).toContainEqual({
        type: 'model-output',
        output: expect.objectContaining({
          type: 'responses',
          rawValue: expect.arrayContaining([
            expect.objectContaining({
              type: 'reasoning',
              encrypted_content: 'opaque-reasoning',
            }),
            expect.objectContaining({ type: 'message', id: 'msg-test' }),
          ]),
        }),
      });
      expect(secondRequestMessages).not.toContainEqual({
        type: 'input-message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: firstResponse }],
        },
      });
    },
  );

  it('preserves retry request errors instead of reporting them as XML parse errors', async () => {
    const requestError = new Error('failed to call AI model service');
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{invalid json}</action-param-json>`),
      )
      .mockRejectedValueOnce(requestError);

    await expect(
      standardPlan('tap the button', {
        uiContext: mockContext(),
        actionSpace: mockActionSpace(),
        modelRuntime: getModelRuntime(mockModelConfig()),
        conversationHistory: new ConversationHistory(),
        includeLocateInPlanning: false,
        effort: 'balance',
      }),
    ).rejects.toBe(requestError);

    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
  });

  it('should tell the model when no previous aiAct actions have been executed', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<log>Tap button</log>
<action-type>Tap</action-type>`),
    );

    await standardPlan('terminate the app, launch it, then tap the AI button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime(mockModelConfig()),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    const messages = rs.mocked(callGenerativeAI).mock.calls[0]?.[0];
    const latestMessage = messages
      ? toChatMessages(messages, resolveImageDetail).at(-1)
      : undefined;
    const textPart = Array.isArray(latestMessage?.content)
      ? latestMessage.content.find((part) => part.type === 'text')
      : undefined;

    expect(textPart?.text).toMatch(
      /^This is the current screenshot\.\n\nNo previous actions/,
    );
    expect(textPart?.text).toContain(
      'No previous actions have been executed in this aiAct execution yet.',
    );
    expect(textPart?.text).toContain(
      'If the instruction asks for actions, choose the first action to execute.',
    );
  });

  it('marks planning as requiring original image detail when locate is included', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<log>Tap button</log>
<action-type>Tap</action-type>`),
    );

    await standardPlan('tap the button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: getModelRuntime({
        ...mockModelConfig(),
        modelFamily: 'qwen3-vl',
      }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: true,
      effort: 'balance',
    });

    expect(latestImage()).toMatchObject({
      type: 'image',
      url: expect.any(String),
    });
    expect(latestImage()).not.toHaveProperty('detail');
    expect(latestCallAIOptions()?.requiresOriginalImageDetail).toBe(true);
  });

  it('uses the standard planning protocol configured by the adapter', async () => {
    const planningProtocol: StandardPlanningProtocol = {
      actionSpaceProtocol: {
        title: 'Custom tools',
        format: 'jsonl',
        includeActionOutputExample: true,
        buildLocateFieldDescription: () => 'CUSTOM_LOCATE_DESCRIPTION',
        buildActionDescription: () => ({
          name: 'CUSTOM_TOOL_DEFINITION',
        }),
      },
      actionOutputProtocol: {
        actionOutputTagNames: ['custom-action'],
        actionOutputRules: 'Return one custom action.',
        actionOutputPlaceholder: '<custom-action>...</custom-action>',
        buildActionOutput: ({ actionName }) =>
          `<custom-action>${actionName}</custom-action>`,
        parseActionOutput: (content) => {
          const type = content.match(
            /<custom-action>([^<]+)<\/custom-action>/,
          )?.[1];
          return type ? { type } : null;
        },
        parseRawLocateParameter: (value) =>
          value as ParsedPlanningLocateParameter,
      },
    };
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(
        '<log>Tap button</log>\n<custom-action>Tap</custom-action>',
      ),
    );

    const result = await standardPlan('tap the button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: {
        config: mockModelConfig(),
        adapter: new ResolvedModelAdapter(
          { planning: { protocol: planningProtocol } },
          'test-planning-protocol',
        ),
      },
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    expect(latestSystemPrompt()).toContain('### Custom tools');
    expect(latestSystemPrompt()).toContain('CUSTOM_TOOL_DEFINITION');
    expect(result.actions).toEqual([{ type: 'Tap' }]);
  });

  it('uses the JSON parser configured by the adapter for planning actions', async () => {
    const jsonParser = rs.fn(() => ({ parsedByCustomParser: true }));
    rs.mocked(callGenerativeAI).mockResolvedValueOnce(
      mockAIResponse(`<log>Tap button</log>
<action-type>Tap</action-type>
<action-param-json>{custom syntax}</action-param-json>`),
    );

    const result = await standardPlan('tap the button', {
      uiContext: mockContext(),
      actionSpace: mockActionSpace(),
      modelRuntime: {
        config: mockModelConfig(),
        adapter: new ResolvedModelAdapter(
          { jsonParser },
          'test-custom-json-parser',
        ),
      },
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: false,
      effort: 'balance',
    });

    expect(jsonParser).toHaveBeenCalledWith('{custom syntax}', {
      source: 'planning-action-param',
      preserveStringValueKeys: undefined,
    });
    expect(result.actions).toEqual([
      {
        type: 'Tap',
        param: { parsedByCustomParser: true },
      },
    ]);
  });

  it('retries once when planning locate coordinates cannot be normalized', async () => {
    const actionSpace: DeviceAction[] = [
      {
        name: 'Tap',
        description: 'Tap an element',
        paramSchema: z.object({ locate: getMidsceneLocationSchema() }),
        call: rs.fn(),
      },
    ];
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"submit","bbox":["invalid"]}}</action-param-json>`),
      )
      .mockResolvedValueOnce(
        mockAIResponse(`<action-type>Tap</action-type>
<action-param-json>{"locate":{"prompt":"submit","bbox":[100,200,300,400]}}</action-param-json>`),
      );
    const yamlFlowInputs: unknown[] = [];
    const buildYamlFlow = rs.mocked(buildYamlFlowFromPlans);
    const originalBuildYamlFlow = buildYamlFlow.getMockImplementation();
    const captureYamlFlowInput = (
      plans: Parameters<typeof buildYamlFlowFromPlans>[0],
      currentActionSpace: Parameters<typeof buildYamlFlowFromPlans>[1],
    ) => {
      yamlFlowInputs.push(structuredClone(plans));
      return originalBuildYamlFlow!(plans, currentActionSpace);
    };
    buildYamlFlow
      .mockImplementationOnce(captureYamlFlowInput)
      .mockImplementationOnce(captureYamlFlowInput);

    const result = await standardPlan('tap submit', {
      uiContext: mockContext(),
      actionSpace,
      modelRuntime: getModelRuntime({
        ...mockModelConfig(),
        modelFamily: 'qwen3-vl',
      }),
      conversationHistory: new ConversationHistory(),
      includeLocateInPlanning: true,
      effort: 'balance',
    });

    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(
      result.actions?.[0]?.param?.locate?.locatedPixelResult?.center,
    ).toEqual([21, 31]);
    expect(yamlFlowInputs).toHaveLength(1);
    expect(yamlFlowInputs[0]).toEqual([
      {
        type: 'Tap',
        param: {
          locate: {
            prompt: 'submit',
            locatedPixelResult: {
              center: [21, 31],
              rect: { left: 10, top: 20, width: 21, height: 21 },
            },
          },
        },
      },
    ]);
    expect(result.yamlFlow).toEqual([{ Tap: '', locate: 'submit' }]);
  });
});
