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

// Read once before package configs load .env. Only package scripts select live suites.
const requestedScope = process.env.MIDSCENE_TEST_SCOPE ?? 'unit';

export const unit = 'tests/unit-test/**/*.test.ts';
export const integration = 'tests/integration/**/*.test.ts';
export const ai = 'tests/ai/**/*.test.ts';

/** All local runs are exactly the union of the package's unit and integration groups. */
export function selectTests(
  groups: {
    unit: string;
    integration?: string;
    [name: string]: string | undefined;
  },
  scope = requestedScope,
) {
  const local = scope === 'all-local';
  let include: string[];
  if (local) {
    include = groups.integration
      ? [groups.unit, groups.integration]
      : [groups.unit];
  } else {
    const pattern = groups[scope];
    if (!pattern || !Object.prototype.hasOwnProperty.call(groups, scope)) {
      throw new Error(
        `Unknown test scope "${scope}". Choose all-local or ${Object.keys(groups).join(', ')}.`,
      );
    }
    include = [pattern];
  }
  const isAI = scope === 'ai' || scope.startsWith('ai:');
  return {
    scope,
    hasUnit: local || scope === 'unit',
    isAI,
    rstest: {
      include,
      ...(isAI ? { setupFiles: ['../../scripts/require-test-model.mjs'] } : {}),
    },
  };
}
