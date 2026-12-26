import { existsSync } from 'node:fs';
import path from 'node:path';
import { runConnectivityTest } from '@/ai-model/connectivity';
import { getModelRuntime } from '@/ai-model/models';
import {
  callAIWithObjectResponse,
  callGenerativeAI,
} from '@/ai-model/service-caller';
import { globalModelConfigManager } from '@midscene/shared/env';
import { localImg2Base64 } from '@midscene/shared/img';
import { beforeAll, describe, expect, it, rs } from '@rstest/core';
import dotenv from 'dotenv';
import { getFixture } from '../utils';

dotenv.config({
  debug: true,
  override: true,
});

rs.setConfig({
  testTimeout: 20 * 1000,
});
const envFiles = [
  '.env.qwen',
  '.env.gemini',
  '.env.doubao',
  '.env.init_json',
  '.env.openai',
  '.env.ui-tars',
];
const configuredEnvFiles = envFiles.filter((envFile) =>
  existsSync(path.resolve(__dirname, `../../${envFile}`)),
);

if (configuredEnvFiles.length === 0) {
  it.skip('requires a provider .env file for live connectivity checks', () => {});
}

configuredEnvFiles.forEach((envFile) => {
  const configPath = path.resolve(__dirname, `../../${envFile}`);

  const isUiTars = envFile === '.env.ui-tars';

  describe(`LLM service connectivity: ${envFile}`, () => {
    const defaultModelConfig = () =>
      globalModelConfigManager.getModelConfig('default');
    const planningModelConfig = () =>
      globalModelConfigManager.getModelConfig('planning');
    const insightModelConfig = () =>
      globalModelConfigManager.getModelConfig('insight');
    const defaultModelRuntime = () => getModelRuntime(defaultModelConfig());

    beforeAll(() => {
      const result = dotenv.config({
        debug: true,
        path: configPath,
        override: true,
      });
      if (result.error) {
        throw result.error;
      }
    });

    it('text only', async () => {
      const result = await callGenerativeAI(
        [
          {
            role: 'system',
            content: 'Answer the question',
          },
          {
            role: 'user',
            content:
              '鲁迅认识周树人吗？回答我：1. 分析原因 2.回答：是/否/无效问题',
          },
        ],
        defaultModelRuntime(),
      );

      expect(result.content.length).toBeGreaterThan(1);
    });

    it.skipIf(isUiTars)('call to get json result', async () => {
      const result = await callAIWithObjectResponse<{ answer: number }>(
        [
          {
            role: 'system',
            content: 'Answer the question with JSON: {answer: number}',
          },
          {
            role: 'user',
            content: '3 x 5 = ?',
          },
        ],
        defaultModelRuntime(),
      );
      expect(result.content).toEqual({ answer: 15 });
    });

    it.skipIf(!isUiTars)('for ui-tars, call to get json result', async () => {
      const result = await callAIWithObjectResponse<{ answer: number }>(
        [
          {
            role: 'system',
            content: `Answer the question
## Output Json String Format
\`\`\`
"{
   "answer": <<is a number, the answer of the question>>, 
}"

## Rules **MUST** follow
- Make sure to return **only** the JSON, with **no additional** text or explanations.
- You **MUST** strict follow up the **Output Json String Format**.
\`\`\`
`,
          },
          {
            role: 'user',
            content: '3 x 5 = ?',
          },
        ],
        defaultModelRuntime(),
      );
      expect(result.content).toEqual({ answer: 15 });
    });

    it('image input', async () => {
      const imagePath = getFixture('baidu.png');
      const result = await callGenerativeAI(
        [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Describe this image in one sentence.',
              },
              {
                type: 'image',
                url: localImg2Base64(imagePath),
                detail: 'high',
              },
            ],
          },
        ],
        defaultModelRuntime(),
      );

      expect(result.content.length).toBeGreaterThan(10);
    });

    it('connectivity suite', async () => {
      const result = await runConnectivityTest({
        defaultModelConfig: defaultModelConfig(),
        planningModelConfig: planningModelConfig(),
        insightModelConfig: insightModelConfig(),
      });

      expect(result.passed).toBe(true);
    });
  });
});
