import { stripVTControlCharacters } from 'node:util';
import type { UIContext } from '@midscene/core';
import type { AgentTestRunnerNodeExecutionContext } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { PlaywrightNodeInput } from './script';
import type { PlaywrightTestRunnerAgent } from './types';

const warn = getDebug('playwright:script', { console: true });
const analysisTimeoutMs = 10_000;
// Leave the runner time to propagate the original error before its timeout.
const errorPropagationMs = 50;

function summarizePlaywrightError(error: Error): string {
  const errors: string[] = [];
  // Avoid call-log payloads, source frames, assertion diffs and nested stacks.
  for (
    let cause: unknown = error;
    cause instanceof Error && errors.length < 3;
    cause = cause.cause
  ) {
    const lines = stripVTControlCharacters(cause.message).split(/\r?\n/);
    const reason = lines[0];
    const waiting = lines.find((line) =>
      /^\s*-?\s*waiting for (?:locator|getBy)/i.test(line),
    );
    errors.push(
      [cause.name, reason, waiting?.trim()]
        .filter(Boolean)
        .join(' ')
        .slice(0, 900),
    );
  }
  return errors.join('\n');
}

async function recordFrame(
  agent: PlaywrightTestRunnerAgent,
  title: string,
  frame?: UIContext,
  abortSignal?: AbortSignal,
) {
  if (abortSignal?.aborted) return;
  try {
    if (frame) {
      await agent.recordToReport?.(title, {
        screenshotBase64: frame.screenshot.base64,
        ...(abortSignal ? { abortSignal } : {}),
      });
    } else if (abortSignal) {
      await agent.recordToReport?.(title, { abortSignal });
    } else {
      await agent.recordToReport?.(title);
    }
  } catch {
    if (!abortSignal?.aborted) {
      warn('Unable to capture the Playwright step screenshot.');
    }
  }
}

function hasInsightModel(agent: PlaywrightTestRunnerAgent) {
  try {
    return Boolean(
      agent.modelConfigManager?.getModelConfig('insight').modelName,
    );
  } catch {
    // Configuration is resolved lazily. A missing model must still allow screenshots.
    warn(
      'Playwright failure analysis skipped: check the insight model configuration.',
    );
    return false;
  }
}

async function captureAndAnalyze(
  agent: PlaywrightTestRunnerAgent,
  input: PlaywrightNodeInput,
  error: Error,
  report: AgentTestRunnerNodeExecutionContext['report'],
  signal: AbortSignal,
) {
  const title = input.intent ?? 'Playwright';
  const enabled = agent.testRunner?.analyzeOnFailure;
  if (
    enabled === false ||
    !(input.analyzeOnFailure ?? enabled) ||
    !report?.setFailureAnalysis ||
    !agent.taskExecutor?._runFailureAnalysis ||
    !agent.getUIContext ||
    !hasInsightModel(agent)
  ) {
    return recordFrame(agent, title, undefined, signal);
  }
  let frame: UIContext;
  try {
    frame = await agent.getUIContext();
  } catch {
    if (signal.aborted) return;
    warn('Playwright failure analysis skipped: could not capture the page.');
    return recordFrame(agent, title, undefined, signal);
  }
  signal.throwIfAborted();
  await recordFrame(agent, title, frame, signal);
  signal.throwIfAborted();
  const answer = await agent.taskExecutor._runFailureAnalysis({
    title: /[\u4e00-\u9fff]/.test(title)
      ? 'Playwright · AI 分析'
      : 'Playwright · AI analysis',
    intent: input.intent,
    error: summarizePlaywrightError(error),
    uiContext: frame,
    abortSignal: signal,
  });
  signal.throwIfAborted();
  if (answer) report.setFailureAnalysis(answer);
}

export async function recordPlaywrightStep(
  agent: PlaywrightTestRunnerAgent,
  input: PlaywrightNodeInput,
  error: Error | undefined,
  { signal, report }: AgentTestRunnerNodeExecutionContext,
) {
  if (signal.aborted) return;
  if (!error) return recordFrame(agent, input.intent ?? 'Playwright');

  // Bound the entire diagnostic, including capture and uncooperative adapters.
  const remaining =
    (report?.deadlineAt ?? Number.POSITIVE_INFINITY) -
    Date.now() -
    errorPropagationMs;
  if (remaining <= 0) return;
  const controller = new AbortController();
  const stop = () => controller.abort();
  const cancelled = new Promise<void>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(), {
      once: true,
    });
  });
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, Math.min(remaining, analysisTimeoutMs));
  try {
    await Promise.race([
      captureAndAnalyze(agent, input, error, report, controller.signal),
      cancelled,
    ]);
    if (controller.signal.aborted && !signal.aborted)
      warn('Playwright failure diagnostics timed out.');
  } catch {
    if (!signal.aborted) warn('Playwright failure analysis unavailable.');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
