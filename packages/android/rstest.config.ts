import path from 'node:path';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import {
  defineVersion,
  deviceTestFiles,
  photonExternal,
} from '../../scripts/rstest-shared';
import { version } from './package.json';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
dotenv.config({
  path: path.join(__dirname, '../../.env'),
});

export default defineConfig({
  name: '@midscene/android',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  coverage: createCoverageConfig(__dirname),
  include: deviceTestFiles({ android: 'tests/ai/**/*.test.ts' }),
  testTimeout: 3 * 60 * 1000, // Global timeout set to 10 seconds
  pool: { maxWorkers: 1 }, // disable parallel file test
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
