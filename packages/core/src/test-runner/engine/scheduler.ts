import type { RetryPolicyConfig } from '../project';

type RetryBackoff = Pick<RetryPolicyConfig, 'backoffMs' | 'backoffFactor'>;

export async function waitForRetry(
  { backoffMs = 0, backoffFactor = 1 }: RetryBackoff,
  attemptIndex: number,
  signal: AbortSignal,
): Promise<void> {
  if (!backoffMs || signal.aborted) return;
  const delay = Math.min(
    2_147_483_647,
    backoffMs * backoffFactor ** attemptIndex,
  );
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** A rejected attempt is an infrastructure failure and is never replayed. */
export async function runDocumentAttempts(
  options: RetryBackoff & {
    retry: number;
    signal: AbortSignal;
    shouldStop(): boolean;
  },
  run: (attemptIndex: number) => Promise<'success' | 'failed' | undefined>,
): Promise<void> {
  for (let attemptIndex = 0; attemptIndex <= options.retry; attemptIndex++) {
    if (options.signal.aborted || options.shouldStop()) return;
    const status = await run(attemptIndex);
    if (status !== 'failed') return;
    if (attemptIndex < options.retry && !options.shouldStop())
      await waitForRetry(options, attemptIndex, options.signal);
  }
}

/** Ordered admission, bounded concurrency, results in invocation order. */
export async function runConcurrentJobs<T>(
  items: readonly T[],
  options: { concurrency: number; shouldStop(): boolean },
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !options.shouldStop()) {
      const index = next++;
      await run(items[index], index);
    }
  };
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(options.concurrency, items.length) }, worker),
  );
  const errors = workers.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  );
  if (errors.length === 1) throw errors[0];
  if (errors.length)
    throw new AggregateError(errors, 'Document scheduling failed');
}
