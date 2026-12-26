import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getModelRuntime } from '@/ai-model/models';
import { ScreenshotItem } from '@/screenshot-item';
import type { UIContext } from '@/types';
import type { IModelConfig } from '@midscene/shared/env';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import { createFakeContext } from '../utils';

import * as serviceCallerActual from '@/ai-model/service-caller/index' with {
  rstest: 'importActual',
};

rs.mock('@/ai-model/service-caller/index', () => ({
  ...serviceCallerActual,
  AIResponseParseError: class AIResponseParseError extends Error {},
  callGenerativeAI: rs.fn(),
  callAIWithObjectResponse: rs.fn(),
  callAIWithStringResponse: rs.fn(),
}));

import { callGenerativeAI } from '@/ai-model/service-caller/index';
import { AiExtractElementInfo } from '@/ai-model/workflows/insight';

describe('insight extraction multi-frame context', () => {
  const modelConfig: IModelConfig = {
    modelFamily: 'qwen2.5-vl',
    modelName: 'test-model',
    modelDescription: 'test-model-desc',
    intent: 'insight',
    slot: 'insight',
  };

  beforeEach(() => {
    rs.clearAllMocks();
    rs.mocked(callGenerativeAI).mockResolvedValue({
      content:
        '<thought>Saw the toast.</thought><data-json>{"result":true}</data-json>',
      usage: undefined,
      reasoning_content: undefined,
    } as any);
  });

  const withSequence = (frameCount: number): UIContext => {
    const base = createFakeContext();
    const sequence = Array.from({ length: frameCount }, () =>
      ScreenshotItem.create(base.screenshot.base64, Date.now()),
    );
    return {
      ...base,
      screenshot: sequence[frameCount - 1],
      screenshotSequence: sequence,
    };
  };

  it('reads a repeated file once per request and preserves each frame', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'insight-frames-'));
    const path = join(dir, 'frame.jpg');
    const frames = [1, 2, 3].map((time) =>
      ScreenshotItem.fromFile(path, 'image/jpeg', time),
    );
    const options = {
      type: 'Query' as const,
      input: { demand: { result: 'boolean' } },
      uiContext: {
        ...createFakeContext(),
        screenshot: frames[2],
        screenshotSequence: frames,
      },
      modelRuntime: getModelRuntime(modelConfig),
    };
    const reads = rs.spyOn(ScreenshotItem.prototype, 'base64', 'get');
    try {
      for (const content of ['first', 'replacement']) {
        writeFileSync(path, content);
        reads.mockClear();
        await AiExtractElementInfo(options);
        expect(reads).toHaveBeenCalledTimes(1);
        const message = rs.mocked(callGenerativeAI).mock.calls.at(-1)?.[0][1];
        assert(message && 'role' in message && Array.isArray(message.content));
        expect(message.content.filter((part) => part.type === 'image')).toEqual(
          frames.map(() => ({
            type: 'image',
            url: `data:image/jpeg;base64,${Buffer.from(content).toString('base64')}`,
          })),
        );
        expect(frames.map((frame) => frame.capturedAt)).toEqual([1, 2, 3]);
        expect(frames.every((frame) => !frame.hasBase64())).toBe(true);
      }
      const png = ScreenshotItem.fromFile(path, 'image/png', 4);
      const inMemory = ScreenshotItem.create('data:image/png;base64,YQ==', 5);
      const mixed = [frames[0], png, inMemory, frames[1]];
      expect(ScreenshotItem.readSequenceBase64(mixed)).toEqual(
        mixed.map((frame) => frame.base64),
      );
    } finally {
      reads.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
    await expect(AiExtractElementInfo(options)).rejects.toThrow(/ENOENT/);
    await AiExtractElementInfo({
      ...options,
      extractOption: { screenshotIncluded: false },
    });
    expect(callGenerativeAI).toHaveBeenCalledTimes(3);
  });

  it('submits every frame plus a sequence note when more than one frame is present', async () => {
    const uiContext = withSequence(3);

    await AiExtractElementInfo<{ result: boolean }>({
      type: 'Query',
      uiContext,
      input: {
        demand: {
          StatementIsTruthy:
            'Boolean, whether a success toast briefly appeared',
        },
      },
      modelRuntime: getModelRuntime(modelConfig),
    });

    const msgs = rs.mocked(callGenerativeAI).mock.calls[0]?.[0];
    const message = msgs?.[1];
    assert(message && 'role' in message);
    assert(Array.isArray(message.content));
    const userContent = message.content;

    const imageParts = userContent.filter((p) => p.type === 'image');
    expect(imageParts).toHaveLength(3);

    const sequenceNote = userContent.find(
      (p) =>
        p.type === 'text' &&
        typeof p.text === 'string' &&
        p.text.includes('consecutive screenshots'),
    );
    expect(sequenceNote).toBeDefined();

    // The note must describe the ordered screenshot record without defining
    // one fixed truth rule for all assertions. The user's wording decides
    // whether to inspect the whole sequence, a later frame, or frame order.
    expect((sequenceNote as any).text).toContain(
      'Interpret the temporal scope from the statement or question itself',
    );
    expect((sequenceNote as any).text).toContain('compare frames in order');
    expect((sequenceNote as any).text).not.toContain('ANY of the frames');
    expect((sequenceNote as any).text).not.toContain(
      'the last image is the most recent state',
    );

    // single-frame note must not be present in sequence mode
    const singleNote = userContent.find(
      (p) =>
        p.type === 'text' &&
        typeof p.text === 'string' &&
        p.text.includes('This is the current screenshot to evaluate.'),
    );
    expect(singleNote).toBeUndefined();
  });

  it('falls back to the single-screenshot path when only one frame is present', async () => {
    const uiContext = withSequence(1);

    await AiExtractElementInfo<{ result: boolean }>({
      type: 'Query',
      uiContext,
      input: {
        demand: {
          StatementIsTruthy:
            'Boolean, whether a success toast briefly appeared',
        },
      },
      modelRuntime: getModelRuntime(modelConfig),
    });

    const msgs = rs.mocked(callGenerativeAI).mock.calls[0]?.[0];
    const message = msgs?.[1];
    assert(message && 'role' in message);
    assert(Array.isArray(message.content));
    const userContent = message.content;

    const imageParts = userContent.filter((p) => p.type === 'image');
    expect(imageParts).toHaveLength(1);

    const singleNote = userContent.find(
      (p) =>
        p.type === 'text' &&
        typeof p.text === 'string' &&
        p.text.includes('This is the current screenshot to evaluate.'),
    );
    expect(singleNote).toBeDefined();
  });
});
