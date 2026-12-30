import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { integration, selectTests } from '../../scripts/rstest-shared';

const suite = selectTests({
  unit: 'tests/*.test.ts',
  integration,
  e2e: 'tests/e2e/**/*.test.ts',
  'ai:create-web': 'tests/e2e/create-web.live.test.ts',
});

export default defineConfig({
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  ...suite.rstest,
  ...(suite.scope === 'e2e'
    ? { exclude: ['tests/e2e/**/*.live.test.ts'], testTimeout: 60_000 }
    : suite.isAI
      ? { testTimeout: 15 * 60_000 }
      : { setupFiles: ['tests/setup.ts'] }),
});
