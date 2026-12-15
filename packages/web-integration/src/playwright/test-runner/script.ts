import { SourceMap } from 'node:module';
import { runInThisContext } from 'node:vm';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import type { TransformFailure } from 'esbuild';
import { z } from 'zod/v4';
import { requirePlaywrightAgent, throwIfAborted } from './utils';

export const playwrightInputSchema = z.strictObject({
  script: z
    .string()
    .regex(/\S/)
    .describe(
      'Trusted JavaScript or TypeScript function body with page, context, expect and signal. Await actions and async assertions.',
    ),
});

export type PlaywrightNodeInput = z.infer<typeof playwrightInputSchema>;

const filename = 'midscene-playwright.ts';

// Locations are relative to the YAML block. The async wrapper adds one line.
function frame(script: string, line: number, column: number) {
  const source = script.split(/\r?\n/)[line - 1] ?? '';
  return `${filename}:${line}:${column}\n| ${source}\n| ${' '.repeat(column - 1)}^`;
}

async function compile(script: string) {
  const { transform } = await import('esbuild');
  try {
    return await transform(
      `(async function playwright(page, context, expect, signal) {\n${script}\n})`,
      {
        loader: 'ts',
        target: 'node20',
        sourcefile: filename,
        sourcemap: 'external',
      },
    );
  } catch (cause) {
    const diagnostic = (cause as TransformFailure).errors?.[0];
    if (!diagnostic?.location) throw cause;
    const { line, column } = diagnostic.location;
    const location = frame(script, Math.max(1, line - 1), column + 1);
    throw new SyntaxError(`${diagnostic.text}\n${location}`);
  }
}

function scriptError(cause: unknown, script: string, map: string) {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const sourceMap = new SourceMap(JSON.parse(map));
  let location: string | undefined;
  const stack = error.stack?.replace(
    /midscene-playwright\.ts:(\d+):(\d+)/g,
    (match, line, column) => {
      const entry = sourceMap.findEntry(Number(line) - 1, Number(column) - 1);
      if (!('originalLine' in entry) || entry.originalLine < 1) return match;
      const col = entry.originalColumn + 1;
      location ??= frame(script, entry.originalLine, col);
      return `${filename}:${entry.originalLine}:${col}`;
    },
  );
  const failure = new Error(
    `Playwright script failed${location ? ` at ${location}` : ''}\n${error.message}`,
    { cause: error.cause },
  );
  failure.name = error.name;
  if (stack) {
    const frames = stack.indexOf('\n    at ');
    failure.stack =
      frames < 0
        ? stack
        : `${error.name}: ${failure.message}${stack.slice(frames)}`;
  }
  return failure;
}

export const playwrightNode: AgentTestRunnerNodeDefinition<PlaywrightNodeInput> =
  {
    name: 'playwright',
    captureExecutions: false,
    title: 'Run a Playwright script',
    description:
      'Run trusted JavaScript or TypeScript on the current Playwright page with Playwright Test expect assertions.',
    stringInputKey: 'script',
    inputSchema: playwrightInputSchema,
    async execute(agent, { script }, { signal }) {
      throwIfAborted(signal, 'playwright');
      const page = requirePlaywrightAgent(agent).interface.underlyingPage;
      const [{ code, map }, { expect }] = await Promise.all([
        compile(script),
        import('playwright/test'),
      ]);
      throwIfAborted(signal, 'playwright');
      // Same trust boundary as project configuration. This is not a sandbox.
      const run = runInThisContext(code, { filename });
      try {
        const data = await run(page, page.context(), expect, signal);
        throwIfAborted(signal, 'playwright');
        return { summary: 'Ran Playwright script', data };
      } catch (error) {
        throwIfAborted(signal, 'playwright');
        throw scriptError(error, script, map);
      }
    },
  };
