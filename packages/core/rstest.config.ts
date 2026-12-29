import path from 'node:path';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import {
  defineVersion,
  localTestFiles,
  photonExternal,
} from '../../scripts/rstest-shared';
import { version } from './package.json';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
dotenv.config({
  path: path.join(__dirname, '../../.env'),
  override: true,
});

const enableAiTest =
  !process.env.MIDSCENE_TEST_SCOPE && Boolean(process.env.AITEST);

export default defineConfig({
  name: '@midscene/core',
  coverage: createCoverageConfig(__dirname),
  include: enableAiTest ? ['tests/ai/**/*.test.ts'] : localTestFiles(),
  retry: process.env.CI ? 1 : 0,
  ...(enableAiTest && process.env.CI ? { pool: { maxWorkers: 2 } } : {}),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '#yaml-execution-context': path.resolve(
        __dirname,
        'src/yaml/execution-context.node.ts',
      ),
      // Tests must not require a prior package build: route the conditional
      // '#proxy-deps' subpath import to the Node source implementation.
      '#proxy-deps': path.resolve(
        __dirname,
        'src/ai-model/service-caller/proxy/proxy-deps.node.ts',
      ),
    },
  },
  source: {
    define: {
      ...defineVersion(version),
      __DEV_REPORT_PATH__: JSON.stringify(
        path.resolve(__dirname, '../../apps/report/dist/index.html'),
      ),
    },
  },
  output: {
    externals: photonExternal,
  },
});
