import { localTestFiles } from '../../scripts/rstest-shared';
export const unitPattern = 'tests/*.test.{mjs,ts,tsx}';
export function studioTestFiles() {
  if (!process.env.MIDSCENE_TEST_SCOPE) {
    const smokeFiles = [
      [process.env.MIDSCENE_STUDIO_RUN_STARTUP_SMOKE, 'startup-smoke'],
      [process.env.MIDSCENE_STUDIO_RUN_STARTUP_SMOKE_AI, 'startup-smoke-ai'],
      [process.env.MIDSCENE_STUDIO_RUN_WEB_PREVIEW_E2E, 'web-preview-e2e'],
    ]
      .filter(([enabled]) => enabled === '1')
      .map(([, name]) => `tests/e2e/${name}.test.mjs`);
    if (smokeFiles.length) return smokeFiles;
  }
  return localTestFiles(unitPattern, 'tests/integration/**/*.test.mjs');
}
