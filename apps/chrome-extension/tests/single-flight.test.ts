import { describe, expect, it, rs } from '@rstest/core';
import { runSingleFlight } from '../src/extension/recorder/hooks/singleFlight';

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

  it('shares an in-progress operation and allows a new one after it settles', async () => {
    let resolveOperation: (() => void) | undefined;
    const operation = new Promise<void>((resolve) => {
      resolveOperation = resolve;
    });
    const action = rs.fn(() => operation);
    const inFlightOperation = { current: null as Promise<void> | null };

    const firstRequest = runSingleFlight(inFlightOperation, action);
    const secondRequest = runSingleFlight(inFlightOperation, action);

    expect(action).toHaveBeenCalledTimes(1);
    expect(secondRequest).toBe(firstRequest);

    resolveOperation?.();
    await firstRequest;
    expect(inFlightOperation.current).toBeNull();

    await runSingleFlight(inFlightOperation, action);
    expect(action).toHaveBeenCalledTimes(2);
  });
});
