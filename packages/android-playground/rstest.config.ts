import path from 'node:path';
import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { integration, selectTests } from '../../scripts/rstest-shared';

const suite = selectTests({ unit: 'tests/unit/**/*.test.ts', integration });

export default defineConfig({
  name: '@midscene/android-playground',
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  ...suite.rstest,
});
