import type { AbstractInterface } from '@/device';
import { rs } from '@rstest/core';
// Mock page implementation
export const mockPage = {
  interfaceType: 'puppeteer',
  mouse: {
    click: rs.fn(),
  },
  actionSpace: rs.fn(() => []),
  screenshotBase64: rs.fn().mockResolvedValue('mock-screenshot'),
  evaluateJavaScript: rs.fn(),
  size: rs.fn().mockResolvedValue({}),
  destroy: rs.fn(),
} as unknown as AbstractInterface;

export const mockedModelConfig = {
  MIDSCENE_MODEL_NAME: 'mock-model',
  MIDSCENE_MODEL_API_KEY: 'mock-api-key',
  MIDSCENE_MODEL_BASE_URL: 'mock-base-url',
  MIDSCENE_MODEL_FAMILY: 'qwen3-vl',
};
