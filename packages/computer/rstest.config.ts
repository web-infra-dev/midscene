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
  name: '@midscene/computer',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  coverage: createCoverageConfig(__dirname),
  include: deviceTestFiles({
    computer: 'tests/ai/*.test.ts',
    'computer-rdp': 'tests/ai/rdp/**/*.test.ts',
  }),
  testTimeout: 3 * 60 * 1000, // Global timeout set to 3 minutes
  hookTimeout: 3 * 60 * 1000,
  retry: process.env.CI ? 1 : 0,
  pool: { maxWorkers: 1 }, // disable parallel file test for desktop automation
  testEnvironment: 'node',
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
