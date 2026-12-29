import path from 'node:path';
import { defineConfig } from '@rstest/core';
import {
  defineVersion,
  integration,
  photonExternal,
  selectTests,
} from '../../scripts/rstest-shared';
import { version } from './package.json';

const suite = selectTests({ unit: 'tests/unit/**/*.test.ts', integration });

export default defineConfig({
  name: '@midscene/connect',
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  ...suite.rstest,
  testTimeout: 30 * 1000,
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
