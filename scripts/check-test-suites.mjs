import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const manifest = require.resolve('@rstest/core/package.json');
const rstest = join(dirname(manifest), require(manifest).bin.rstest);

// Use Rstest itself so exclusions and multi-project configs count too.
// Listing files never starts a test worker or connects to a device.
function collect(cwd, scope) {
  const output = execFileSync(
    process.execPath,
    [rstest, 'list', '--filesOnly', '--json'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, MIDSCENE_TEST_SCOPE: scope },
    },
  );
  const files = JSON.parse(output).map(({ file }) => file);
  assert.ok(files.length, `${cwd} has no tests for ${scope}`);
  return files;
}

for (const root of ['apps', 'packages']) {
  for (const name of readdirSync(root)) {
    const cwd = resolve(root, name);
    const packageFile = join(cwd, 'package.json');
    if (!existsSync(packageFile)) continue;
    const { scripts = {} } = require(packageFile);
    if (
      !Object.values(scripts).some((script) =>
        script.includes('MIDSCENE_TEST_SCOPE='),
      )
    )
      continue;
    const scopes = new Set();
    for (const [command, script] of Object.entries(scripts)) {
      if (!script.includes('rstest')) continue;
      const scope = script.match(/\bMIDSCENE_TEST_SCOPE=(\S+)/)?.[1];
      assert.ok(scope, `${name} ${command} needs an explicit scope`);
      scopes.add(scope);
    }
    for (const scope of ['all-local', 'unit', ...scopes]) {
      const command = scope === 'all-local' ? 'test' : `test:${scope}`;
      assert.ok(
        scripts[command]?.includes(`MIDSCENE_TEST_SCOPE=${scope} rstest run`),
        `${name} needs ${command} for ${scope}`,
      );
    }
    scopes.delete('all-local');
    const files = [];
    const local = [];
    for (const scope of scopes) {
      const group = collect(cwd, scope);
      files.push(...group);
      if (scope === 'unit' || scope === 'integration') local.push(...group);
    }
    const expected = readdirSync(join(cwd, 'tests'), { recursive: true })
      .filter((file) => /\.test\.(?:tsx?|mjs)$/.test(file))
      .map((file) => join(cwd, 'tests', file));
    assert.deepEqual(
      files.sort(),
      expected.sort(),
      `${name} must select each file exactly once`,
    );
    assert.deepEqual(
      collect(cwd, 'all-local').sort(),
      local.sort(),
      `${name} local suite differs from unit + integration`,
    );
    console.log(`${name}: ${files.length} files (${local.length} local)`);
  }
}
