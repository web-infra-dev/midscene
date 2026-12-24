import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller/index';
import { AiExtractElementInfo } from '@/ai-model/workflows/insight';
import type { IModelConfig } from '@midscene/shared/env';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import { createFakeContext } from '../../../utils';

import * as serviceCallerActual from '@/ai-model/service-caller/index' with {
  rstest: 'importActual',
};

rs.mock('@/ai-model/service-caller/index', () => ({
  ...serviceCallerActual,
  callGenerativeAI: rs.fn(),
}));

describe('doubao insight', () => {
  const modelConfig: IModelConfig = {
    modelFamily: 'doubao-seed',
    modelName: 'test-model',
    modelDescription: 'test-model-desc',
    intent: 'insight',
    slot: 'insight',
    retryCount: 1,
    retryInterval: 0,
  };

  beforeEach(() => {
    rs.clearAllMocks();
  });

  it('uses the Seed protocol for the shared Insight workflow', async () => {
    rs.mocked(callGenerativeAI).mockResolvedValue({
      content:
        '<observation>The success toast is visible.</observation><seed:tool_call><function name="extract_data"><parameter name="data" string="true">{"StatementIsTruthy":true}</parameter></function></seed:tool_call>',
      isStreamed: false,
    });

    const result = await AiExtractElementInfo<{
      StatementIsTruthy: boolean;
    }>({
      uiContext: createFakeContext(),
      type: 'Query',
      input: {
        demand: {
          StatementIsTruthy: 'Boolean, whether the success toast is visible',
        },
      },
      modelRuntime: getModelRuntime(modelConfig),
    });

    expect(result.parseResult).toEqual({
      thought: 'The success toast is visible.',
      data: { StatementIsTruthy: true },
    });

    const [messages] = rs.mocked(callGenerativeAI).mock.calls[0];
    expect(messages[0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining('"name":"extract_data"'),
    });
    expect(messages[1]).toMatchObject({
      role: 'user',
      content: expect.arrayContaining([
        expect.objectContaining({ type: 'image' }),
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('<DATA_DEMAND>'),
        }),
      ]),
    });
  });
});
