import { afterEach, expect, it, rs } from '@rstest/core';
import { deviceTestFiles } from '../rstest-shared';

afterEach(() => {
  rs.unstubAllEnvs();
});

it('keeps live devices and AI out of the combined local run', () => {
  rs.stubEnv('AI_TEST_TYPE', 'android');
  rs.stubEnv('MIDSCENE_TEST_SCOPE', 'all-local');
  const suites = { android: 'tests/ai/**/*.test.ts' };
  expect(deviceTestFiles(suites)).toEqual([
    'tests/unit-test/**/*.test.ts',
    'tests/integration/**/*.test.ts',
  ]);
  rs.stubEnv('MIDSCENE_TEST_SCOPE', 'device');
  expect(deviceTestFiles(suites)).toEqual(['tests/e2e/**/*.test.ts']);
  rs.stubEnv('MIDSCENE_TEST_SCOPE', undefined);
  expect(deviceTestFiles(suites)).toEqual([suites.android]);
});

it('keeps Studio unit and integration tests when a smoke flag is inherited', async () => {
  rs.stubEnv('MIDSCENE_STUDIO_RUN_STARTUP_SMOKE_AI', '1');
  rs.stubEnv('MIDSCENE_TEST_SCOPE', 'all-local');
  const { studioTestFiles } = await import('../../apps/studio/test-files');
  expect(studioTestFiles()).toEqual([
    'tests/*.test.{mjs,ts,tsx}',
    'tests/integration/**/*.test.mjs',
  ]);
  rs.stubEnv('MIDSCENE_TEST_SCOPE', undefined);
  expect(studioTestFiles()).toContain('tests/e2e/startup-smoke-ai.test.mjs');
});
