import { describe, expect, it, rs } from '@rstest/core';
import { runSingleFlight } from '../src/controller/single-flight';

describe('runSingleFlight', () => {
  it('shares the promise even when the first action re-enters synchronously', async () => {
    const pending = { current: null as Promise<string> | null };
    const other = rs.fn(async () => 'duplicate');
    let nested: Promise<string> | undefined;
    const first = runSingleFlight(pending, async () => {
      nested = runSingleFlight(pending, other);
      return 'first';
    });
    expect(nested).toBe(first);
    expect(other).not.toHaveBeenCalled();
    await expect(first).resolves.toBe('first');
    expect(pending.current).toBeNull();
  });

  it('reuses the in-flight promise for concurrent calls', async () => {
    const pendingRef: { current: Promise<string> | null } = {
      current: null,
    };
    let resolveTask: (value: string) => void = () => {
      throw new Error('task resolver was not initialized');
    };
    const task = rs.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTask = resolve;
        }),
    );

    const first = runSingleFlight(pendingRef, task);
    const second = runSingleFlight(pendingRef, task);

    expect(task).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);

    resolveTask('done');

    await expect(first).resolves.toBe('done');
    await expect(second).resolves.toBe('done');
  });

  it('clears the pending promise after settlement', async () => {
    const pendingRef: { current: Promise<string> | null } = {
      current: null,
    };
    const task = rs
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second');

    await expect(runSingleFlight(pendingRef, task)).resolves.toBe('first');
    expect(pendingRef.current).toBeNull();

    await expect(runSingleFlight(pendingRef, task)).resolves.toBe('second');
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('clears the pending promise after rejection so the next call can retry', async () => {
    const pendingRef: { current: Promise<string> | null } = {
      current: null,
    };
    const task = rs
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('recovered');

    await expect(runSingleFlight(pendingRef, task)).rejects.toThrow('boom');
    expect(pendingRef.current).toBeNull();

    await expect(runSingleFlight(pendingRef, task)).resolves.toBe('recovered');
    expect(task).toHaveBeenCalledTimes(2);
  });
});
