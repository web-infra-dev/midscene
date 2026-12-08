import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from '@rstest/core';

const workflow = fs.readFileSync(
  new URL('../../.github/workflows/release.yml', import.meta.url),
  'utf8',
);
const releaseScript = workflow
  .match(/ {4}- name: release\n[\s\S]*? {6}run: \|\n([\s\S]*?)\n {4}- name:/)[1]
  .replace(/^ {8}/gm, '');
const directories = [];
const supportsShell =
  process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0;

afterEach(() => {
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

function runRelease({
  version = 'patch',
  token = 'test-app-token',
  exit = 0,
} = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-git-auth-'));
  directories.push(cwd);
  execFileSync('git', ['init', '--quiet', cwd]);
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  // Substitute only the publishing script. Git reads the actual authentication
  // configuration inherited by that child process; no network or publish runs.
  fs.writeFileSync(
    path.join(bin, 'node'),
    `#!/usr/bin/env bash
set -eu
git config --get-urlmatch http.extraheader "$GITHUB_SERVER_URL/owner/repo.git" > auth.txt
printf '%s' "$GITHUB_TOKEN" > api-token.txt
printf '%s' "\${NPM_CONFIG_PROVENANCE-unset}" > provenance.txt
printf '%s\\n' "$@" > args.txt
exit "$TEST_RELEASE_EXIT"
`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_TOKEN: 'test-api-token',
    RELEASE_PUSH_TOKEN: token,
    RELEASE_VERSION_INPUT: version,
    TEST_RELEASE_EXIT: String(exit),
  };
  env.NPM_CONFIG_PROVENANCE = undefined;
  const result = spawnSync(
    'bash',
    ['-e', '-o', 'pipefail', '-c', releaseScript],
    {
      cwd,
      env,
      encoding: 'utf8',
    },
  );
  return { cwd, result };
}

describe.skipIf(!supportsShell)('release Git authentication', () => {
  it.each([
    ['patch', 0, 'unset'],
    ['prepatch', 0, 'false'],
    ['minor', 7, 'unset'],
  ])(
    'uses the App only for Git during %s (exit %i)',
    (version, exit, provenance) => {
      const { cwd, result } = runRelease({ version, exit });
      const encoded = Buffer.from('x-access-token:test-app-token').toString(
        'base64',
      );
      expect(result.status).toBe(exit);
      expect(fs.readFileSync(path.join(cwd, 'auth.txt'), 'utf8').trim()).toBe(
        `AUTHORIZATION: basic ${encoded}`,
      );
      expect(result.stdout).toContain(`::add-mask::${encoded}`);
      expect(result.stdout).not.toContain('test-app-token');
      expect(fs.readFileSync(path.join(cwd, 'api-token.txt'), 'utf8')).toBe(
        'test-api-token',
      );
      expect(fs.readFileSync(path.join(cwd, 'provenance.txt'), 'utf8')).toBe(
        provenance,
      );
      expect(fs.readFileSync(path.join(cwd, 'args.txt'), 'utf8')).toBe(
        `./scripts/release.js\n--version=${version}\n`,
      );
      expect(
        fs.readFileSync(path.join(cwd, '.git/config'), 'utf8'),
      ).not.toContain('AUTHORIZATION');
    },
  );

  it('fails before invoking the release script when the App token is missing', () => {
    const { cwd, result } = runRelease({ token: '' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Release GitHub App token is required');
    expect(fs.existsSync(path.join(cwd, 'args.txt'))).toBe(false);
  });
});
