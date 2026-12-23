import { afterEach, describe, expect, it, rs } from '@rstest/core';
import type { Browser } from 'puppeteer';
import {
  cleanupPuppeteerTest,
  createBrowserCleanup,
} from '../../ai/web/puppeteer/cleanup';
import { launchPage } from '../../ai/web/puppeteer/utils';

const { warning, launch } = rs.hoisted(() => ({
  warning: rs.fn(),
  launch: rs.fn(),
}));
rs.mock('@midscene/shared/logger', () => ({
  getDebug: () => warning,
}));
rs.mock('@/puppeteer/agent-launcher', () => ({
  launchPuppeteerPage: launch,
}));
rs.mock('@/puppeteer', () => ({
  PuppeteerWebPage: class {},
}));

function deferred() {
  const state = { resolve: () => {} };
  const promise = new Promise<void>((resolve) => {
    state.resolve = resolve;
  });
  return { promise, resolve: () => state.resolve() };
}

function fixture() {
  const process = {
    exitCode: null as number | null,
    signalCode: null,
    kill: rs.fn().mockReturnValue(true),
  };
  const browser = {
    process: rs.fn(() => process),
    disconnect: rs.fn().mockResolvedValue(undefined),
  };
  return {
    browser: browser as unknown as Browser,
    process,
    disconnect: browser.disconnect,
  };
}

afterEach(() => {
  rs.useRealTimers();
  rs.clearAllMocks();
});

describe('Puppeteer test browser cleanup', () => {
  it('uses one bounded cleanup for the browser launched by launchPage', async () => {
    rs.useFakeTimers();
    const { browser, process } = fixture();
    const operation = deferred();
    const dispose = rs.fn(() => operation.promise);
    process.kill.mockImplementation(() => {
      operation.resolve();
      return true;
    });
    launch.mockResolvedValue({
      page: { browser: () => browser },
      freeFn: [{ name: 'puppeteer_browser', fn: dispose }],
    });
    const { reset } = await launchPage('about:blank');
    const first = reset();
    expect(reset()).toBe(first);
    await rs.advanceTimersByTimeAsync(3_000);
    await first;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(process.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('shares one graceful cleanup between repeated reset calls', async () => {
    rs.useFakeTimers();
    const { browser, process } = fixture();
    const cleanup = rs.fn().mockResolvedValue(undefined);
    const reset = createBrowserCleanup(browser, cleanup);
    const first = reset();
    expect(reset()).toBe(first);
    await first;
    await reset();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(process.kill).not.toHaveBeenCalled();
    expect(rs.getTimerCount()).toBe(0);
  });

  it('terminates only its captured browser when graceful cleanup stalls', async () => {
    rs.useFakeTimers();
    const { browser, process, disconnect } = fixture();
    const operation = deferred();
    process.kill.mockImplementation(() => {
      operation.resolve();
      return true;
    });
    const reset = createBrowserCleanup(browser, () => operation.promise);
    const pending = reset();
    await rs.advanceTimersByTimeAsync(2_999);
    expect(process.kill).not.toHaveBeenCalled();
    await rs.advanceTimersByTimeAsync(1);
    await pending;
    expect(process.kill).toHaveBeenCalledWith('SIGKILL');
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(rs.getTimerCount()).toBe(0);
  });

  it('preserves graceful cleanup errors without terminating the process', async () => {
    const { browser, process } = fixture();
    const error = new Error('cleanup failed');
    const reset = createBrowserCleanup(browser, async () => {
      throw error;
    });
    await expect(reset()).rejects.toBe(error);
    expect(process.kill).not.toHaveBeenCalled();
  });

  it('does not terminate an already exited process for stalled profile cleanup', async () => {
    rs.useFakeTimers();
    const { browser, process } = fixture();
    process.exitCode = 0;
    const reset = createBrowserCleanup(browser, () => deferred().promise);
    const assertion = expect(reset()).rejects.toThrow(
      'without a running owned browser process',
    );
    await rs.advanceTimersByTimeAsync(3_000);
    await assertion;
    expect(process.kill).not.toHaveBeenCalled();
  });

  it('fails when the owned process cannot be terminated', async () => {
    rs.useFakeTimers();
    const { browser, process } = fixture();
    process.kill.mockReturnValue(false);
    const reset = createBrowserCleanup(browser, () => deferred().promise);
    const assertion = expect(reset()).rejects.toThrow(
      'Failed to terminate the owned Puppeteer test browser',
    );
    await rs.advanceTimersByTimeAsync(3_000);
    await assertion;
  });

  it('bounds the remaining cleanup wait after terminating the browser', async () => {
    rs.useFakeTimers();
    const { browser } = fixture();
    const reset = createBrowserCleanup(browser, () => deferred().promise);
    const assertion = expect(reset()).rejects.toThrow(
      'did not settle within 2000ms',
    );
    await rs.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(rs.getTimerCount()).toBe(0);
  });
});

describe('Puppeteer test attempt cleanup', () => {
  it('keeps late cleanup bound to the original agents and reset', async () => {
    const operation = deferred();
    const first = { destroy: rs.fn(() => operation.promise) };
    const second = { destroy: rs.fn().mockResolvedValue(undefined) };
    const retry = { destroy: rs.fn().mockResolvedValue(undefined) };
    const originalReset = rs.fn().mockResolvedValue(undefined);
    const retryReset = rs.fn().mockResolvedValue(undefined);
    const state = { agents: [first, second], reset: originalReset };
    const pending = cleanupPuppeteerTest(state.agents, state.reset);
    state.agents.splice(1, 1, retry);
    state.reset = retryReset;
    operation.resolve();
    await pending;
    expect(second.destroy).toHaveBeenCalledTimes(1);
    expect(originalReset).toHaveBeenCalledTimes(1);
    expect(retry.destroy).not.toHaveBeenCalled();
    expect(retryReset).not.toHaveBeenCalled();
  });

  it('resets the browser and destroys other agents after a destroy error', async () => {
    const error = new Error('destroy failed');
    const first = { destroy: rs.fn().mockRejectedValue(error) };
    const second = { destroy: rs.fn().mockResolvedValue(undefined) };
    const reset = rs.fn().mockResolvedValue(undefined);
    await expect(cleanupPuppeteerTest([first, second], reset)).rejects.toBe(
      error,
    );
    expect(second.destroy).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('reports both agent and browser cleanup failures', async () => {
    const destroyError = new Error('destroy failed');
    const resetError = new Error('reset failed');
    const agent = { destroy: rs.fn().mockRejectedValue(destroyError) };
    const reset = rs.fn().mockRejectedValue(resetError);
    await expect(cleanupPuppeteerTest([agent], reset)).rejects.toMatchObject({
      errors: [destroyError, resetError],
    });
  });

  it('destroys each captured agent once and ignores missing agents', async () => {
    const agent = { destroy: rs.fn().mockResolvedValue(undefined) };
    await cleanupPuppeteerTest([agent, undefined, agent]);
    expect(agent.destroy).toHaveBeenCalledTimes(1);
  });
});
