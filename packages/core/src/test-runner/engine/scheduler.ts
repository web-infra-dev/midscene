/** A rejected attempt is an infrastructure failure and is never replayed. */
export async function runDocumentAttempts(
  options: { retry: number; signal: AbortSignal; shouldStop(): boolean },
  run: (attemptIndex: number) => Promise<'success' | 'failed' | undefined>,
): Promise<void> {
  for (let attemptIndex = 0; attemptIndex <= options.retry; attemptIndex++) {
    if (options.signal.aborted || options.shouldStop()) return;
    const status = await run(attemptIndex);
    if (status !== 'failed') return;
  }
}
