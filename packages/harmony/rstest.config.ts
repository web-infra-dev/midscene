import path from 'node:path';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import {
  ai,
  defineVersion,
  photonExternal,
  selectTests,
  unit,
} from '../../scripts/rstest-shared';
import { version } from './package.json';

dotenv.config({
  path: path.join(__dirname, '../../.env'),
});

const suite = selectTests({ unit, ai });

export default defineConfig({
  name: '@midscene/harmony',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  coverage: createCoverageConfig(__dirname),
  ...suite.rstest,
  testTimeout: 3 * 60 * 1000,
  pool: { maxWorkers: 1 },
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
