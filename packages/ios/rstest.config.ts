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

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
dotenv.config({
  path: path.join(__dirname, '../../.env'),
});

const suite = selectTests({ unit, ai, device: 'tests/e2e/**/*.test.ts' });

export default defineConfig({
  name: '@midscene/ios',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  coverage: createCoverageConfig(__dirname),
  ...suite.rstest,
  testTimeout: 3 * 60 * 1000, // Global timeout set to 10 seconds
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
