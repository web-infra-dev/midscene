import path from 'node:path';
import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { localTestFiles } from '../../scripts/rstest-shared';

export default defineConfig({
  name: '@midscene/android-playground',
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  coverage: createCoverageConfig(__dirname),
  testEnvironment: 'node',
  include: localTestFiles('tests/unit/**/*.test.ts'),
});
