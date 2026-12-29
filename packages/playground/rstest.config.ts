import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { localTestFiles } from '../../scripts/rstest-shared';

export default defineConfig({
  name: '@midscene/playground',
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  include: localTestFiles('tests/unit/**/*.test.ts'),
  globalSetup: ['./tests/global-setup.ts'],
  setupFiles: ['./tests/setup.ts'],
  env: {
    NODE_ENV: 'test',
  },
});
