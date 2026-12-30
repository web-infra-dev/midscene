import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import {
  integration,
  photonExternal,
  selectTests,
  unit,
} from '../../scripts/rstest-shared';

dotenv.config({
  path: path.join(__dirname, '../../.env'),
});

const suite = selectTests({
  unit,
  integration,
  ai: 'tests/ai/bin.test.ts',
  'ai:bridge': 'tests/ai/bridge.test.ts',
  e2e: 'tests/e2e/**/*.test.ts',
});

export default defineConfig({
  coverage: createCoverageConfig(__dirname),
  ...(suite.scope === 'e2e'
    ? { pool: { maxWorkers: 1 } }
    : suite.isAI && process.env.CI
      ? { pool: { maxWorkers: 2 } }
      : {}),
  projects: [
    {
      name: '@midscene/cli',
      root: __dirname,
      ...suite.rstest,
      exclude: ['tests/unit-test/benchmark-grounding/**'],
      testTimeout: 3 * 60 * 1000,
      retry: suite.scope === 'e2e' ? 0 : process.env.CI ? 1 : 0,
      resolve: {
        alias: { '@': path.resolve(__dirname, 'src') },
      },
      output: { externals: photonExternal },
    },
    ...(suite.hasUnit
      ? [
          {
            name: '@midscene/cli/benchmark-grounding',
            root: __dirname,
            include: ['tests/unit-test/benchmark-grounding/**/*.test.ts'],
            testTimeout: 15000,
            source: {
              define: {
                'import.meta.url': JSON.stringify(
                  pathToFileURL(
                    path.resolve(__dirname, 'src/benchmark-grounding/index.ts'),
                  ).href,
                ),
              },
            },
            resolve: {
              alias: { '@': path.resolve(__dirname, 'src') },
            },
            output: {
              externals: [
                photonExternal,
                '@midscene/core',
                '@midscene/shared/img',
                '@midscene/shared/env',
                '@midscene/shared/logger',
              ],
            },
          },
        ]
      : []),
  ],
});
