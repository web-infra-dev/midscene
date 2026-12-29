import path from 'node:path';
import { defineConfig } from '@rstest/core';
import dotenv from 'dotenv';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { defineVersion, photonExternal } from '../../scripts/rstest-shared';
import { version } from './package.json';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
dotenv.config({
  path: path.join(__dirname, '../../.env'),
});

export default defineConfig({
  name: '@midscene/shared',
  coverage: createCoverageConfig(__dirname),
  include: ['tests/unit-test/**/*.test.ts'],
  resolve: {
    alias: {
      '#console-context': path.resolve(
        __dirname,
        'src/console-context.node.ts',
      ),
      '@': path.resolve(__dirname, 'src'),
    },
  },
  source: {
    define: defineVersion(version),
  },
  output: {
    externals: photonExternal,
  },
});
