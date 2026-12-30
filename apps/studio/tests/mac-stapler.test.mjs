import { afterEach, describe, expect, it, rs } from '@rstest/core';
import { notarizeMacArtifact } from '../scripts/mac-notarization.mjs';
import { runMacStapler } from '../scripts/mac-stapler.mjs';

const networkError = (output = 'stdout', code = -1005) =>
  Object.assign(new Error('stapler exited with code 68'), {
    code: 68,
    [output]: `error is Error Domain=NSURLErrorDomain Code=${code} "The network connection was lost."\nThe validate action failed! Error 68.\n`,
  });

afterEach(() => {
  rs.restoreAllMocks();
});

describe('macOS stapler retries', () => {
  it.each(['staple', 'validate'])(
    'runs %s once when it succeeds',
    async (action) => {
      const execute = rs.fn().mockResolvedValue({ stdout: '', stderr: '' });
      const wait = rs.fn();
      const targetPath = '/tmp/Midscene Studio Beta.app';

      await runMacStapler(action, targetPath, { execute, wait });

      expect(execute).toHaveBeenCalledExactlyOnceWith('xcrun', [
        'stapler',
        action,
        targetPath,
      ]);
      expect(wait).not.toHaveBeenCalled();
    },
  );

  it.each(['stdout', 'stderr'])(
    'retries the release network failure reported in %s and preserves diagnostics',
    async (stream) => {
      const error = networkError(stream);
      const write = rs.spyOn(process[stream], 'write').mockReturnValue(true);
      const log = rs.spyOn(console, 'log').mockImplementation(() => {});
      const execute = rs
        .fn()
        .mockRejectedValueOnce(error)
        .mockResolvedValue({ stdout: '', stderr: '' });
      const wait = rs.fn().mockResolvedValue(undefined);

      await runMacStapler('validate', '/tmp/Studio.app', { execute, wait });

      expect(execute).toHaveBeenCalledTimes(2);
      expect(wait).toHaveBeenCalledExactlyOnceWith(5000);
      expect(write).toHaveBeenCalledWith(error[stream]);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('attempt 1/3'));
    },
  );

  it('fails after three network failures with increasing delays and the final error', async () => {
    rs.spyOn(process.stdout, 'write').mockReturnValue(true);
    rs.spyOn(console, 'log').mockImplementation(() => {});
    const finalError = networkError('stdout', -1001);
    const execute = rs
      .fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockRejectedValue(finalError);
    const wait = rs.fn().mockResolvedValue(undefined);

    await expect(
      runMacStapler('staple', '/tmp/Studio.dmg', { execute, wait }),
    ).rejects.toBe(finalError);

    expect(execute).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[5000], [10000]]);
  });

  it('retries a request timeout', async () => {
    rs.spyOn(process.stderr, 'write').mockReturnValue(true);
    rs.spyOn(console, 'log').mockImplementation(() => {});
    const execute = rs
      .fn()
      .mockRejectedValueOnce(networkError('stderr', -1001))
      .mockResolvedValue({ stdout: '', stderr: '' });
    const wait = rs.fn().mockResolvedValue(undefined);

    await runMacStapler('validate', '/tmp/Studio.app', { execute, wait });

    expect(execute).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledExactlyOnceWith(5000);
  });

  it.each([
    { code: 68, stdout: 'A ticket has not been stapled to this software.' },
    { code: 65, stderr: 'Could not validate ticket.' },
    { code: 68, stderr: 'Error Domain=NSURLErrorDomain Code=-1200' },
    { code: 'ENOENT' },
  ])('does not retry a non-network failure: %j', async (details) => {
    rs.spyOn(process.stdout, 'write').mockReturnValue(true);
    rs.spyOn(process.stderr, 'write').mockReturnValue(true);
    const error = Object.assign(new Error('stapler failed'), details);
    const execute = rs.fn().mockRejectedValue(error);
    const wait = rs.fn();

    await expect(
      runMacStapler('validate', '/tmp/Studio.app', { execute, wait }),
    ).rejects.toBe(error);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('macOS notarization recovery', () => {
  it.each(['Studio.app', 'Studio.dmg'])(
    'validates %s after submission without stapling it twice',
    async (appPath) => {
      const options = {
        appPath,
        appleApiKey: '/tmp/fixture.p8',
        appleApiKeyId: 'fixture',
      };
      const submit = rs.fn().mockResolvedValue(undefined);
      const staple = rs.fn().mockResolvedValue(undefined);

      await notarizeMacArtifact(options, { submit, staple });

      expect(submit).toHaveBeenCalledExactlyOnceWith(options);
      expect(staple.mock.calls).toEqual([['validate', appPath]]);
    },
  );

  it.each(['Studio.app', 'Studio.dmg'])(
    'recovers the library-internal network failure for %s without submitting again',
    async (appPath) => {
      rs.spyOn(console, 'error').mockImplementation(() => {});
      rs.spyOn(console, 'log').mockImplementation(() => {});
      const error = new Error(
        'Failed to staple your application with code: 68\n\nError Domain=NSURLErrorDomain Code=-1005 "The network connection was lost."',
      );
      const submit = rs.fn().mockRejectedValue(error);
      const staple = rs.fn().mockResolvedValue(undefined);

      await notarizeMacArtifact({ appPath }, { submit, staple });

      expect(submit).toHaveBeenCalledTimes(1);
      expect(staple.mock.calls).toEqual([
        ['staple', appPath],
        ['validate', appPath],
      ]);
      expect(console.error).toHaveBeenCalledWith(error.message);
    },
  );

  it.each([
    'notarytool submission failed: Error Domain=NSURLErrorDomain Code=-1005',
    'Failed to staple your application with code: 68\nA ticket has not been stapled.',
    'Failed to staple your application with code: 68\nError Domain=NSURLErrorDomain Code=-1200',
    'Invalid notarization credentials',
  ])(
    'propagates failures outside the recoverable staple phase: %s',
    async (message) => {
      const error = new Error(message);
      const submit = rs.fn().mockRejectedValue(error);
      const staple = rs.fn();

      await expect(
        notarizeMacArtifact({ appPath: 'Studio.app' }, { submit, staple }),
      ).rejects.toBe(error);

      expect(submit).toHaveBeenCalledTimes(1);
      expect(staple).not.toHaveBeenCalled();
    },
  );

  it('propagates exhausted staple recovery without validating or resubmitting', async () => {
    rs.spyOn(console, 'error').mockImplementation(() => {});
    rs.spyOn(console, 'log').mockImplementation(() => {});
    const submit = rs
      .fn()
      .mockRejectedValue(
        new Error(
          'Failed to staple your application with code: 68\nError Domain=NSURLErrorDomain Code=-1005',
        ),
      );
    const finalError = new Error('stapler recovery exhausted');
    const staple = rs.fn().mockRejectedValue(finalError);

    await expect(
      notarizeMacArtifact({ appPath: 'Studio.dmg' }, { submit, staple }),
    ).rejects.toBe(finalError);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(staple.mock.calls).toEqual([['staple', 'Studio.dmg']]);
  });

  it('propagates validation failures without repeating submission', async () => {
    const error = new Error('validation failed');
    const submit = rs.fn().mockResolvedValue(undefined);
    const staple = rs.fn().mockRejectedValue(error);

    await expect(
      notarizeMacArtifact({ appPath: 'Studio.app' }, { submit, staple }),
    ).rejects.toBe(error);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(staple.mock.calls).toEqual([['validate', 'Studio.app']]);
  });
});

// The fake xcrun uses a POSIX shebang; stapler itself is macOS-only.
