/**
 * Shared building blocks for the per-package `rstest.config.ts` files, so the
 * same boilerplate is defined once instead of copy-pasted across packages.
 */

/**
 * Externalize the photon native addon. Rspack cannot bundle its prebuilt
 * binary, so every node-target test config marks it as a CommonJS external.
 */
export const photonExternal = {
  '@silvia-odwyer/photon': 'commonjs @silvia-odwyer/photon',
} as const;

/**
 * Build the `source.define` entry that injects a package version as the
 * `__VERSION__` global. Centralizes the encoding so configs don't drift between
 * `` `'${version}'` `` and `JSON.stringify(version)`.
 */
export function defineVersion(version: string): { __VERSION__: string } {
  return { __VERSION__: JSON.stringify(version) };
}

/** Keep the package test target lightweight and collect both groups in coverage runs. */
export function localTestFiles(
  unitPattern = 'tests/unit-test/**/*.test.ts',
  integration = 'tests/integration/**/*.test.ts',
) {
  switch (process.env.MIDSCENE_TEST_SCOPE) {
    case 'integration':
      return [integration];
    case 'all-local':
      return [unitPattern, integration];
    default:
      return [unitPattern];
  }
}

/** A local run must never inherit an opt-in AI or live device selection. */
export function deviceTestFiles(aiSuites: Record<string, string>) {
  const scope = process.env.MIDSCENE_TEST_SCOPE;
  if (scope === 'device') return ['tests/e2e/**/*.test.ts'];
  const type = process.env.AI_TEST_TYPE;
  if (!scope && type && Object.hasOwn(aiSuites, type)) return [aiSuites[type]];
  return localTestFiles();
}
