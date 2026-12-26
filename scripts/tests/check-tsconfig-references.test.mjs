import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@rstest/core';

it('checks all roots and identifies each affected project on a cycle', () => {
  // Stay under the workspace so the fixture resolves the same TypeScript.
  const root = mkdtempSync(
    join(fileURLToPath(new URL('../../', import.meta.url)), '.reference-test-'),
  );
  const script = join(root, 'scripts/check-tsconfig-references.mjs');
  const run = () =>
    spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  function project(name, dependency) {
    const dir = join(root, 'packages', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
    writeFileSync(
      join(dir, 'index.ts'),
      dependency ? `import '${dependency}';` : 'export {};',
    );
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { composite: true },
        references: dependency ? [{ path: `../${dependency}` }] : [],
      }),
    );
  }
  try {
    mkdirSync(join(root, 'scripts'));
    copyFileSync(
      fileURLToPath(
        new URL('../check-tsconfig-references.mjs', import.meta.url),
      ),
      script,
    );
    project('a', 'b');
    project('b');
    project('c', 'd');
    project('d');
    const valid = run();
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain('passed for 2 referenced tsconfigs');
    project('d', 'c');
    const invalid = run();
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toContain('✓ cycles packages/a/tsconfig.json');
    expect(invalid.stderr).toContain('✗ cycles packages/c/tsconfig.json');
    expect(invalid.stderr).toContain('✗ cycles packages/d/tsconfig.json');
    expect(invalid.stderr).toContain('TS6202');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
