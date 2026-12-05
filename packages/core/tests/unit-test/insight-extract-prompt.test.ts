import assert from 'node:assert/strict';
import { extractInsightParam } from '@/agent/ui-utils';
import { getModelRuntime } from '@/ai-model/models';
import Service from '@/service';
import type { ServiceExtractParam } from '@/types';
import type { IModelConfig } from '@midscene/shared/env';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import { createFakeContext } from '../utils';

import * as serviceCallerActual from '@/ai-model/service-caller/index' with {
  rstest: 'importActual',
};
import * as imgActual from '@midscene/shared/img' with {
  rstest: 'importActual',
};

rs.mock('@/ai-model/service-caller/index', () => ({
  ...serviceCallerActual,
  AIResponseParseError: class AIResponseParseError extends Error {},
  callGenerativeAI: rs.fn(),
  callAIWithObjectResponse: rs.fn(),
  callAIWithStringResponse: rs.fn(),
}));

rs.mock('@midscene/shared/img', () => ({
  ...imgActual,
  preProcessImageUrl: rs
    .fn()
    .mockResolvedValue('data:image/png;base64,REFERENCE'),
}));

import { callGenerativeAI } from '@/ai-model/service-caller/index';
import { AiExtractElementInfo } from '@/ai-model/workflows/insight';
import { preProcessImageUrl } from '@midscene/shared/img';

describe('insight extraction prompt assembly', () => {
  const modelConfig: IModelConfig = {
    modelFamily: 'qwen2.5-vl',
    modelName: 'test-model',
    modelDescription: 'test-model-desc',
    intent: 'insight',
    slot: 'insight',
    retryCount: 1,
    retryInterval: 2000,
  };

  beforeEach(() => {
    rs.clearAllMocks();
    rs.mocked(callGenerativeAI).mockResolvedValue({
      content:
        '<observation>Looks correct.</observation><data-json>{"result":true}</data-json>',
      usage: undefined,
      reasoning_content: undefined,
    } as any);
  });

  it('keeps the original assertion for the report and builds the boolean demand at extraction', async () => {
    const uiContext = createFakeContext();
    const service = new Service(uiContext);
    const runtime = getModelRuntime(modelConfig);
    const booleanFn = rs
      .fn()
      .mockResolvedValue({ value: true, rawResponse: 'true' });
    const modelRuntime = {
      ...runtime,
      adapter: {
        ...runtime.adapter,
        insight: { ...runtime.adapter.insight, booleanFn },
      },
    };
    const input = {
      demand: 'The logo matches',
      images: [{ name: 'logo', url: './logo.png' }],
      convertHttpImage2Base64: false,
    };
    const result = await service.extract(
      input,
      modelRuntime,
      'Assert',
      { userContext: 'Header only' },
      undefined,
      uiContext,
    );
    expect(booleanFn).toHaveBeenCalledWith(
      expect.objectContaining({
        input: {
          ...input,
          demand: {
            StatementIsTruthy: expect.stringContaining(
              'whether the following statement is true: The logo matches',
            ),
          },
        },
        extractOption: { userContext: 'Header only' },
      }),
    );
    expect(result.dump.userQuery.dataDemand).toBe('The logo matches');
    expect(result.data).toEqual({ StatementIsTruthy: true });
  });

  it.each([true, false])(
    'requests a loading signal only for tracked numeric reads (%s)',
    async (checkNumberLoading) => {
      await AiExtractElementInfo({
        type: 'Number',
        input: { demand: 'account balance' },
        checkNumberLoading,
        uiContext: createFakeContext(),
        modelRuntime: getModelRuntime(modelConfig),
      });
      const user = rs.mocked(callGenerativeAI).mock.calls[0]?.[0]?.[1];
      const rendered = JSON.stringify(user);
      expect(rendered).toContain('account balance');
      expect(rendered.includes('valueIsLoading')).toBe(checkNumberLoading);
      expect(
        rendered.includes('including counting or calculating when requested'),
      ).toBe(checkNumberLoading);
    },
  );

  it('displays the whole structured query even when its fields are named demand and images', () => {
    const dataDemand = { demand: 'Order title', images: 'Image count' };
    expect(extractInsightParam({ dataDemand }).content).toBe(
      JSON.stringify(dataDemand),
    );
  });

  it.each<ServiceExtractParam>([
    'Read the page title',
    { title: 'Page title' },
    { Boolean: 'Read the Boolean field' },
    { StatementIsTruthy: 'Read the StatementIsTruthy field' },
    { Boolean: 'Is the page ready?', title: 'Page title' },
  ])(
    'uses generative extraction for non-boolean queries even with a boolean adapter: %j',
    async (dataQuery) => {
      const runtime = getModelRuntime(modelConfig);
      const booleanFn = rs.fn();
      const modelRuntime = {
        ...runtime,
        adapter: {
          ...runtime.adapter,
          insight: { ...runtime.adapter.insight, booleanFn },
        },
      };
      await AiExtractElementInfo({
        type: 'Query',
        uiContext: createFakeContext(),
        input: { demand: dataQuery },
        modelRuntime,
      });
      expect(booleanFn).not.toHaveBeenCalled();
      expect(callGenerativeAI).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { type: 'Boolean', key: 'Boolean' },
    { type: 'Assert', key: 'StatementIsTruthy' },
    { type: 'WaitFor', key: 'StatementIsTruthy' },
  ] as const)(
    'uses the boolean adapter for $type tasks',
    async ({ type, key }) => {
      const runtime = getModelRuntime(modelConfig);
      const booleanFn = rs
        .fn()
        .mockResolvedValue({ value: true, rawResponse: 'boolean response' });
      const modelRuntime = {
        ...runtime,
        adapter: {
          ...runtime.adapter,
          insight: { ...runtime.adapter.insight, booleanFn },
        },
      };
      const result = await AiExtractElementInfo({
        uiContext: createFakeContext(),
        type,
        input: { demand: 'Is the page ready?' },
        modelRuntime,
      });
      expect(result.parseResult.data).toEqual({ [key]: true });
      expect(booleanFn).toHaveBeenCalledTimes(1);
      expect(callGenerativeAI).not.toHaveBeenCalled();
    },
  );

  it('marks the current screenshot as primary and reference images as supporting context', async () => {
    const context = createFakeContext();

    const result = await AiExtractElementInfo<{ result: boolean }>({
      type: 'Assert',
      uiContext: context,
      input: {
        demand: '有点赞按钮',
        images: [
          {
            name: 'like-button',
            url: 'https://example.com/ref.png',
          },
        ],
        convertHttpImage2Base64: true,
      },

      modelRuntime: getModelRuntime(modelConfig),
    });

    expect(result.parseResult.data).toEqual({ result: true });
    expect(preProcessImageUrl).toHaveBeenCalledWith(
      'https://example.com/ref.png',
      true,
    );

    const msgs = rs.mocked(callGenerativeAI).mock.calls[0]?.[0];
    expect(msgs).toHaveLength(5);
    expect(msgs?.[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining(
        'The user will provide a current screenshot to evaluate, and may provide its contents.',
      ),
    });
    expect(msgs?.[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining(
        'Reference images are supporting context only unless <DATA_DEMAND> explicitly asks for comparison, matching, or reasoning about them.',
      ),
    });
    expect(msgs?.[1]).toMatchObject({
      role: 'user',
      content: expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining(
            'This is the current screenshot to evaluate.',
          ),
        }),
        expect.objectContaining({
          type: 'image',
          url: expect.stringMatching(/^data:image\/png;base64,/),
        }),
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining(
            'whether the following statement is true: 有点赞按钮',
          ),
        }),
      ]),
    });
    expect(msgs?.[2]).toMatchObject({
      role: 'user',
      content: [
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining(
            'reference images are supporting context only',
          ),
        }),
      ],
    });
    expect(msgs?.[3]).toMatchObject({
      role: 'user',
      content: [
        expect.objectContaining({
          type: 'text',
          text: "this is the reference image named 'like-button'. It is a reference image, not the current screenshot:",
        }),
      ],
    });
    expect(msgs?.[4]).toMatchObject({
      role: 'user',
      content: [
        expect.objectContaining({
          type: 'image',
          url: 'data:image/png;base64,REFERENCE',
        }),
      ],
    });
  });

  it('passes abortSignal to the AI caller', async () => {
    const abortController = new AbortController();

    await AiExtractElementInfo<{ result: boolean }>({
      type: 'Query',
      uiContext: createFakeContext(),
      input: {
        demand: {
          StatementIsTruthy: 'Boolean, whether the success toast is visible',
        },
      },
      modelRuntime: getModelRuntime(modelConfig),
      abortSignal: abortController.signal,
    });

    expect(rs.mocked(callGenerativeAI).mock.calls[0]?.[2]).toEqual({
      abortSignal: abortController.signal,
      semanticRetryAttempt: 0,
    });
  });

  it('renders the selected context as one model prompt block', async () => {
    await AiExtractElementInfo<{ result: boolean }>({
      type: 'Query',
      uiContext: createFakeContext(),
      input: {
        demand: {
          StatementIsTruthy: 'Boolean, whether the success toast is visible',
        },
      },
      extractOption: {
        userContext: 'Only consider visible UI state.',
      },
      modelRuntime: getModelRuntime(modelConfig),
    });

    const userMessage = rs.mocked(callGenerativeAI).mock.calls[0]?.[0]?.[1];
    assert(userMessage && 'role' in userMessage);
    const demandMessage = Array.isArray(userMessage?.content)
      ? userMessage.content.find(
          (item) => item.type === 'text' && item.text.includes('<CONTEXT>'),
        )
      : undefined;
    expect(demandMessage).toMatchObject({
      type: 'text',
      text: expect.stringContaining(
        '<CONTEXT>\nOnly consider visible UI state.\n</CONTEXT>',
      ),
    });
  });

  it('retries once when the insight XML response cannot be parsed', async () => {
    rs.mocked(callGenerativeAI)
      .mockResolvedValueOnce({
        content: '<observation>Looks correct.</observation>',
        usage: undefined,
        reasoning_content: undefined,
      } as any)
      .mockResolvedValueOnce({
        content:
          '<observation>Looks correct.</observation><data-json>{"result":true}</data-json>',
        usage: undefined,
        reasoning_content: undefined,
      } as any);

    const result = await AiExtractElementInfo<{ result: boolean }>({
      type: 'Query',
      uiContext: createFakeContext(),
      input: {
        demand: {
          StatementIsTruthy: 'Boolean, whether the success toast is visible',
        },
      },
      modelRuntime: getModelRuntime(modelConfig),
    });

    expect(callGenerativeAI).toHaveBeenCalledTimes(2);
    expect(
      rs.mocked(callGenerativeAI).mock.calls.map((call) => call[2]),
    ).toEqual([
      expect.objectContaining({ semanticRetryAttempt: 0 }),
      expect.objectContaining({ semanticRetryAttempt: 1 }),
    ]);
    const retryFeedback = rs
      .mocked(callGenerativeAI)
      .mock.calls[1]?.[0]?.at(-1);
    assert(retryFeedback && 'role' in retryFeedback);
    expect(retryFeedback).toMatchObject({ role: 'user' });
    expect(retryFeedback?.content).toEqual(
      expect.stringContaining('Missing required field: data-json'),
    );
    expect(result.parseResult.data).toEqual({ result: true });
  });
});
