import type { RetryPolicyConfig } from '../project';

type RetryBackoff = Pick<
  RetryPolicyConfig,
  'backoffMs' | 'backoffFactor' | 'backoffJitter'
>;

export function computeBackoffDelay(
  { backoffMs = 0, backoffFactor = 1, backoffJitter = 0 }: RetryBackoff,
  attemptIndex: number,
  random = Math.random,
): number {
  if (!backoffMs) return 0;
  const base = Math.min(
    2_147_483_647,
    backoffMs * backoffFactor ** attemptIndex,
  );
  if (!backoffJitter) return base;
  const factor = 1 + (random() * 2 - 1) * backoffJitter;
  return Math.max(0, Math.min(2_147_483_647, Math.round(base * factor)));
}

export async function waitForRetry(
  policy: RetryBackoff,
  attemptIndex: number,
  signal: AbortSignal,
): Promise<void> {
  if (!policy.backoffMs || signal.aborted) return;
  const delay = computeBackoffDelay(policy, attemptIndex);
  if (!delay) return;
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
