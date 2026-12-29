import path from 'node:path';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import {
  defineVersion,
  integration,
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

const suite = selectTests({
  unit,
  integration,
  ai: 'tests/ai/*.test.ts',
  'ai:rdp': 'tests/ai/rdp/login-form.test.ts',
  'ai:rdp:live': 'tests/ai/rdp/real-session-*.test.ts',
  'device:linux': 'tests/e2e/linux-drag-and-drop.test.ts',
  'device:windows': 'tests/e2e/windows-desktop-smoke.test.ts',
  'device:macos': 'tests/e2e/macos-desktop-smoke.test.ts',
  'device:xrdp': 'tests/e2e/rdp/**/*.test.ts',
});

export default defineConfig({
  name: '@midscene/computer',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  coverage: createCoverageConfig(__dirname),
  ...suite.rstest,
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
