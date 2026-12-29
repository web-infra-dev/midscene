import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { integration, selectTests, unit } from '../../scripts/rstest-shared';

const suite = selectTests({ unit, integration });

export default defineConfig({
  name: '@midscene/webdriver',
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  ...suite.rstest,
});
