import { defineConfig } from '@rstest/core';
import { createCoverageConfig } from '../../scripts/rstest-coverage';
import { stubStyleRules } from '../../scripts/rstest-style-stub';

export default defineConfig({
  name: '@midscene/recorder-ui',
  coverage: createCoverageConfig(__dirname),
  include: ['tests/**/*.test.{ts,tsx}'],
  tools: {
    ...stubStyleRules.tools,
    swc: { jsc: { transform: { react: { runtime: 'automatic' } } } },
  },
});
