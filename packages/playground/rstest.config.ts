import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { integration, selectTests } from '../../scripts/rstest-shared';

const suite = selectTests({ unit: 'tests/unit/**/*.test.ts', integration });

export default defineConfig({
  name: '@midscene/playground',
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  ...suite.rstest,
  globalSetup: ['./tests/global-setup.ts'],
  setupFiles: ['./tests/setup.ts'],
  env: {
    NODE_ENV: 'test',
  },
});
