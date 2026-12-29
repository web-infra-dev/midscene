import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { localTestFiles } from '../../scripts/rstest-shared';

export default defineConfig({
  name: '@midscene/webdriver',
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  include: localTestFiles(),
});
