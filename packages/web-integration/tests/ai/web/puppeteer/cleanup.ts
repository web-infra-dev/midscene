import { getDebug } from '@midscene/shared/logger';
import type { Browser } from 'puppeteer';

const warning = getDebug('puppeteer:test-cleanup', { console: true });

async function settlesWithin(
  operation: Promise<unknown>,
  timeoutMs: number,
): Promise<boolean> {
  const state: { timer?: ReturnType<typeof setTimeout> } = {};
  const timeout = new Promise<false>((resolve) => {
    state.timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([operation.then(() => true), timeout]);
  } finally {
    clearTimeout(state.timer);
  }
}

export function createBrowserCleanup(
  browser: Browser,
  cleanup: () => Promise<void>,
) {
  const state: { completion?: Promise<void> } = {};
  return () => {
    state.completion ??= (async () => {
      const operation = Promise.resolve().then(cleanup);
      if (await settlesWithin(operation, 3_000)) {
        return;
      }
      const browserProcess = browser.process();
      if (
        !browserProcess ||
        browserProcess.exitCode !== null ||
        browserProcess.signalCode !== null
      ) {
        throw new Error(
          'Puppeteer test cleanup exceeded 3000ms without a running owned browser process',
        );
      }
      warning('Graceful test browser cleanup exceeded 3000ms; terminating it');
      if (!browserProcess.kill('SIGKILL')) {
        throw new Error('Failed to terminate the owned Puppeteer test browser');
      }
      await browser.disconnect();
      if (!(await settlesWithin(operation, 2_000))) {
        throw new Error(
          'Puppeteer test cleanup did not settle within 2000ms after terminating its browser',
        );
      }
    })();
    return state.completion;
  };
}

export async function cleanupPuppeteerTest(
  agents: Array<{ destroy(): Promise<void> } | undefined>,
  reset?: () => Promise<void>,
) {
  const ownedAgents = [...new Set(agents)];
  const errors: unknown[] = [];
  for (const agent of ownedAgents) {
    try {
      await agent?.destroy();
    } catch (error) {
      errors.push(error);
    }
  }
  try {
    await reset?.();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Puppeteer test cleanup failed');
  }
}
