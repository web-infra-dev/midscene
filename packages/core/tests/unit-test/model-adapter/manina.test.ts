import { getModelAdapter } from '@/ai-model/models';
import { resolveModelForTaskType } from '@/ai-model/models/model-fallback';
import { ModelConfigManager } from '@midscene/shared/env';
import { describe, expect, it } from '@rstest/core';

const adapter = getModelAdapter('manina');

describe('manina model adapter', () => {
  it('registers as a locate-only openai-chat generative adapter', () => {
    expect(adapter.modelType).toBe('generative');
    expect(adapter.supportedProtocols).toEqual(['openai-chat']);
    expect(adapter.allowedTaskTypes).toEqual(['locate']);
  });

  it('defaults temperature to 0 and respects explicit user temperature', () => {
    expect(adapter.chatCompletion.buildChatCompletionParams({}).config).toEqual(
      {
        temperature: 0,
      },
    );
    expect(
      adapter.chatCompletion.buildChatCompletionParams({
        baseURL: 'https://llm.manina.ai/v1',
        userConfig: { temperature: 0.3 },
      }).config,
    ).toEqual({
      temperature: 0.3,
    });
  });

  it('forwards OpenRouter reasoning parameters only for OpenRouter endpoints', () => {
    expect(
      adapter.chatCompletion.buildChatCompletionParams({
        baseURL: 'https://openrouter.ai/api/v1',
        userConfig: {},
      }).config,
    ).toEqual({
      temperature: 0,
      reasoning: { enabled: false },
    });

    expect(
      adapter.chatCompletion.buildChatCompletionParams({
        baseURL: 'https://openrouter.ai/api/v1',
        userConfig: {
          reasoningEnabled: true,
          reasoningEffort: 'high',
          reasoningBudget: 1024,
          temperature: 0.2,
        },
      }).config,
    ).toEqual({
      temperature: 0.2,
      reasoning: { enabled: true, effort: 'high', max_tokens: 1024 },
    });

    expect(
      adapter.chatCompletion.buildChatCompletionParams({
        baseURL: 'https://openrouter.ai/api/v1',
        userConfig: { reasoningEnabled: 'default' },
      }).config,
    ).toEqual({
      temperature: 0,
    });

    expect(
      adapter.chatCompletion.buildChatCompletionParams({
        baseURL: 'https://llm.manina.ai/v1',
        userConfig: {
          reasoningEnabled: true,
          reasoningEffort: 'high',
          reasoningBudget: 1024,
        },
      }).config,
    ).toEqual({
      temperature: 0,
    });
  });

  it('parses normalized bbox_2d coordinates and not-found responses across element and searchArea', () => {
    const { locate } = adapter;
    if (locate.kind !== 'standard' || !locate.searchArea) {
      throw new Error('Expected standard locate adapter with searchArea');
    }

    for (const operation of [locate.element, locate.searchArea]) {
      const { promptSpec } = operation.resultCodec;
      expect(promptSpec.resultKey).toBe('bbox_2d');
      expect(operation.protocol.expectedJsonObjectResponse).toBe(true);

      const located = operation.protocol.parseRawResponse(
        '{"bbox_2d": [100, 200, 300, 400]}',
        promptSpec,
      );
      expect(located).toEqual({
        kind: 'located',
        target: [100, 200, 300, 400],
      });
      if (located.kind !== 'located') {
        throw new Error('Expected located result');
      }

      expect(
        operation.resultCodec.toPixelResult(located.target, {
          preparedSize: { width: 3000, height: 2000 },
        }),
      ).toEqual({
        center: [601, 601],
        rect: { left: 300, top: 400, width: 601, height: 401 },
      });

      expect(
        operation.protocol.parseRawResponse(
          '{"bbox_2d": [], "error": "Element not on screen: Submit button"}',
          promptSpec,
        ),
      ).toEqual({
        kind: 'not-found',
        error: 'Element not on screen: Submit button',
      });
    }

    expect(
      locate.searchArea.protocol.parseRawResponse(
        '{"bbox_2d": [100, 200, 300, 400], "references_bbox_2d": [[500, 600, 700, 800]]}',
        locate.searchArea.resultCodec.promptSpec,
      ),
    ).toEqual({
      kind: 'located',
      target: [100, 200, 300, 400],
      references: [[500, 600, 700, 800]],
    });
  });

  it('routes locate tasks to manina while keeping planning, boolean, and extract on the general default model', () => {
    const configs = new ModelConfigManager({
      MIDSCENE_MODEL_NAME: 'gemini-2.5-pro',
      MIDSCENE_MODEL_FAMILY: 'gemini',
      MIDSCENE_MODEL_BASE_URL:
        'https://generativelanguage.googleapis.com/v1beta/openai',
      MIDSCENE_MODEL_API_KEY: 'test-default-key',
      MIDSCENE_LOCATE_MODEL_NAME: 'manina-locate-1',
      MIDSCENE_LOCATE_MODEL_FAMILY: 'manina',
      MIDSCENE_LOCATE_MODEL_BASE_URL: 'https://llm.manina.ai/v1',
      MIDSCENE_LOCATE_MODEL_API_KEY: 'test-manina-key',
    });

    const locateRuntime = resolveModelForTaskType(configs, 'locate', 'locate');
    expect(locateRuntime.config).toMatchObject({
      modelName: 'manina-locate-1',
      modelFamily: 'manina',
      intent: 'locate',
      slot: 'locate',
    });
    expect(locateRuntime.modelFallback).toBeUndefined();

    for (const [intent, taskType] of [
      ['planning', 'planning'],
      ['insight', 'boolean'],
      ['insight', 'extract'],
      ['default', 'general'],
    ] as const) {
      const runtime = resolveModelForTaskType(configs, intent, taskType);
      expect(runtime.config).toMatchObject({
        modelName: 'gemini-2.5-pro',
        modelFamily: 'gemini',
        intent,
        slot: 'default',
      });
      expect(runtime.modelFallback).toBeUndefined();
    }
  });

  it('falls back to the general default model when manina is configured on a non-locate slot', () => {
    const configs = new ModelConfigManager({
      MIDSCENE_MODEL_NAME: 'qwen3.5-plus',
      MIDSCENE_MODEL_FAMILY: 'qwen3.5',
      MIDSCENE_MODEL_BASE_URL:
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
      MIDSCENE_MODEL_API_KEY: 'test-default-key',
      MIDSCENE_PLANNING_MODEL_NAME: 'manina-locate-1',
      MIDSCENE_PLANNING_MODEL_FAMILY: 'manina',
      MIDSCENE_PLANNING_MODEL_BASE_URL: 'https://llm.manina.ai/v1',
      MIDSCENE_INSIGHT_MODEL_NAME: 'manina-locate-1',
      MIDSCENE_INSIGHT_MODEL_FAMILY: 'manina',
      MIDSCENE_INSIGHT_MODEL_BASE_URL: 'https://llm.manina.ai/v1',
    });

    for (const [intent, taskType] of [
      ['planning', 'planning'],
      ['insight', 'boolean'],
      ['insight', 'extract'],
    ] as const) {
      const runtime = resolveModelForTaskType(configs, intent, taskType);
      expect(runtime.config).toMatchObject({
        modelName: 'qwen3.5-plus',
        modelFamily: 'qwen3.5',
        intent,
        slot: 'default',
      });
      expect(runtime.modelFallback).toEqual({
        requestedModel: 'manina-locate-1',
        requestedSlot: intent,
        taskType,
        reason: `manina does not support ${taskType}; using the default model`,
      });
    }

    const fallbackFromLocateSlot = resolveModelForTaskType(
      new ModelConfigManager({
        MIDSCENE_MODEL_NAME: 'qwen3.5-plus',
        MIDSCENE_MODEL_FAMILY: 'qwen3.5',
        MIDSCENE_MODEL_BASE_URL:
          'https://dashscope.aliyuncs.com/compatible-mode/v1',
        MIDSCENE_MODEL_API_KEY: 'test-default-key',
        MIDSCENE_LOCATE_MODEL_NAME: 'manina-locate-1',
        MIDSCENE_LOCATE_MODEL_FAMILY: 'manina',
        MIDSCENE_LOCATE_MODEL_BASE_URL: 'https://llm.manina.ai/v1',
      }),
      'locate',
      'planning',
    );
    expect(fallbackFromLocateSlot.config).toMatchObject({
      modelName: 'qwen3.5-plus',
      modelFamily: 'qwen3.5',
      intent: 'locate',
      slot: 'default',
    });
    expect(fallbackFromLocateSlot.modelFallback).toMatchObject({
      requestedModel: 'manina-locate-1',
      requestedSlot: 'locate',
      taskType: 'planning',
    });
  });

  it('rejects non-locate tasks when manina is configured as the default model', () => {
    const configs = new ModelConfigManager({
      MIDSCENE_MODEL_NAME: 'manina-locate-1',
      MIDSCENE_MODEL_FAMILY: 'manina',
      MIDSCENE_MODEL_BASE_URL: 'https://llm.manina.ai/v1',
      MIDSCENE_MODEL_API_KEY: 'test-manina-key',
    });

    expect(
      resolveModelForTaskType(configs, 'locate', 'locate').config.modelFamily,
    ).toBe('manina');

    for (const [intent, taskType] of [
      ['planning', 'planning'],
      ['insight', 'boolean'],
      ['insight', 'extract'],
      ['default', 'general'],
    ] as const) {
      expect(() => resolveModelForTaskType(configs, intent, taskType)).toThrow(
        `The default model cannot perform ${taskType}. Configure a general-purpose default model.`,
      );
    }
  });
});
