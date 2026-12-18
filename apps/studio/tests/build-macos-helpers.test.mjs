import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@rstest/core';

const script = path.resolve(__dirname, '../scripts/build-macos-helpers.sh');
const bin = 'packages/computer/bin/darwin';

describe.skipIf(process.platform === 'win32')('Studio macOS helpers', () => {
  let root;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-helpers-'));
    const write = async (file, contents) => {
      const dest = path.join(root, file);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, contents, { mode: 0o755 });
    };
    await write('include/openssl/ssl.h', '');
    await write('lib/libssl.a', '');
    await write('lib/libcrypto.a', '');
    await write('LICENSE.txt', 'OpenSSL');
    await write(`${bin}/rdp-helper`, '#!/bin/sh\necho started');
    // Run the actual script with a local toolchain fixture, without network access.
    for (const [name, body] of Object.entries({
      brew: 'echo brew',
      curl: 'echo curl; exit ${CURL_STATUS:-0}',
      shasum: 'read -r hash file; test "${BAD_HASH:-}" != 1',
      tar: 'echo FreeRDP > "$4/LICENSE"',
      cmake: 'echo cmake',
      pnpm: 'echo "pnpm $*"; echo "${MIDSCENE_FREERDP_PREFIX:-}"',
      // Xcode 16.4 treats every argument after -verify_arch as an architecture.
      lipo: 'test "$*" = "packages/computer/bin/darwin/rdp-helper -verify_arch x86_64"',
      otool: 'echo "$2:"; echo "${DYLIB:-/usr/lib/libSystem.B.dylib}"',
    })) {
      await write(name, `#!/bin/sh\nset -eu\n${body}\n`);
    }
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  function run(arch, env = {}) {
    return spawnSync('bash', [script, arch], {
      cwd: root,
      env: {
        PATH: `${root}:/usr/bin:/bin`,
        RUNNER_TEMP: root,
        OPENSSL_ROOT_DIR: root,
        ...env,
      },
      encoding: 'utf8',
    });
  }

  it('uses only the system toolchain and the private prefix on Intel', async () => {
    const result = run('x64');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('brew');
    expect(result.stdout).toContain(
      'pnpm --filter @midscene/computer run build:native',
    );
    expect(result.stdout).toContain('/install\nstarted');
    for (const name of ['FreeRDP', 'OpenSSL']) {
      expect(
        await fs.readFile(path.join(root, bin, `${name}-LICENSE.txt`), 'utf8'),
      ).toContain(name);
    }
    expect(
      (await fs.readdir(root)).filter((name) => name.startsWith('freerdp.')),
    ).toEqual([]);
  });

  it('keeps Homebrew on arm64 and rejects unknown architectures', () => {
    const arm = run('arm64');
    expect(arm.status).toBe(0);
    expect(arm.stdout.trim()).toBe(
      'brew\npnpm --filter @midscene/computer run build:native',
    );
    expect(run('invalid').status).not.toBe(0);
  });

  it('stops before configuring an incomplete or unverified build', async () => {
    expect(run('x64', { CURL_STATUS: '22' }).status).toBe(22);
    const badHash = run('x64', { BAD_HASH: '1' });
    expect(badHash.status).not.toBe(0);
    expect(badHash.stdout.trim()).toBe('curl');
    await fs.unlink(path.join(root, 'lib/libssl.a'));
    const missing = run('x64');
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('libssl.a');
    expect(missing.stdout).toBe('');
  });

  it('rejects a helper that only works with runner-local libraries', () => {
    const result = run('x64', { DYLIB: '/usr/local/lib/libwinpr3.dylib' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('libwinpr3.dylib');
    expect(result.stdout).not.toContain('started');
  });
});
