import path from 'node:path';
import { defineConfig } from '@rstest/core';
import { defineVersion } from '../../scripts/rstest-shared';
import { version } from './package.json';

export default defineConfig({
  name: '@midscene/echo',
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  include: ['tests/**/*.test.ts'],
  testTimeout: 30 * 1000,
  source: {
    define: defineVersion(version),
  },
});
