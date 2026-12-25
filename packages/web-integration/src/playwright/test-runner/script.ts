import { readFile } from 'node:fs/promises';
import { SourceMap, createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { TransformFailure } from 'esbuild';
import type { BrowserContext, Page } from 'playwright';
import { z } from 'zod/v4';
import { recordPlaywrightStep } from './failure-analysis';
import { describeScriptFailure, recoverAction, runIntent } from './fallback';
import { type PlaywrightTestRunnerAgent, playwrightStrategies } from './types';
import { requirePlaywrightAgent, throwIfAborted } from './utils';

const warn = getDebug('playwright:script', { console: true });

export interface PlaywrightScriptContext {
  page: Page;
  context: BrowserContext;
  expect: typeof import('playwright/test').expect;
  signal: AbortSignal;
  /** Step-specific values from YAML. Empty when the step omits params. */
  params: Record<string, unknown>;
}

export type PlaywrightScript = (ctx: PlaywrightScriptContext) => unknown;

/** Contextually type the callback in both JavaScript and TypeScript editors. */
export function definePlaywrightScript<T>(
  run: (ctx: PlaywrightScriptContext) => T,
) {
  return run;
}

const strategySchema = z.enum(playwrightStrategies);
const missingIntent =
  'Playwright ai-only strategy requires a nonempty playwright.intent.';
const missingScriptOrFile =
  'Specify exactly one of playwright.script or playwright.file unless using ai-only strategy.';

export const playwrightInputSchema = z
  .strictObject({
    intent: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Step goal for the report, screenshot title and optional AI fallback.',
      ),
    strategy: strategySchema
      .optional()
      .describe(
        'Execution strategy for this Playwright step. "auto-fallback" (default) runs the script first and falls back to AI intent only on eligible runtime failures (never on read, compile, load, or assertion errors). "script-only" runs only the script. "ai-only" runs only the AI intent and skips script loading.',
      ),
    analyzeOnFailure: z
      .boolean()
      .optional()
      .describe(
        'Send the intent, error and screenshot to the configured model on runtime failure. Off unless enabled here or on the Agent.',
      ),
    params: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Step-specific values available to the Playwright script as params.',
      ),
    script: z
      .string()
      .regex(/\S/)
      .optional()
      .describe(
        'Inline JavaScript or TypeScript module exporting a default function receiving { page, context, expect, signal, params }.',
      ),
    file: z
      .string()
      .regex(/\.[jt]s$/i)
      .optional()
      .describe(
        'Path to a .js or .ts module exporting a default function, relative to the workflow YAML file.',
      ),
  })
  .refine(({ script, file }) => script === undefined || file === undefined, {
    message: 'Specify at most one of playwright.script or playwright.file.',
  })
  .refine(
    ({ script, file, intent }) =>
      script !== undefined || file !== undefined || !!intent,
    {
      message:
        'Specify playwright.script, playwright.file, or playwright.intent.',
    },
  )
  .refine(
    ({ script, file, strategy }) =>
      strategy === undefined ||
      strategy === 'ai-only' ||
      (script === undefined) !== (file === undefined),
    {
      message: missingScriptOrFile,
    },
  )
  .refine(({ strategy, intent }) => strategy !== 'ai-only' || !!intent, {
    path: ['intent'],
    message: missingIntent,
  });

export type PlaywrightNodeInput = z.infer<typeof playwrightInputSchema>;

const inlineName = 'midscene-playwright.ts';

function frame(file: string, source: string, line: number, column: number) {
  return `${file}:${line}:${column}\n| ${source}\n| ${' '.repeat(column - 1)}^`;
}

async function compile(input: PlaywrightNodeInput, sourceFile?: string) {
  const base = sourceFile ? dirname(sourceFile) : process.cwd();
  const path = resolve(base, input.file ?? inlineName);
  const script = input.file ? await readFile(path, 'utf8') : input.script;
  if (!script?.trim()) {
    throw new Error(`Empty Playwright script: ${path}`);
  }
  const name = basename(path);
  const { transform } = await import('esbuild');
  const displayPath = input.file ? path : inlineName;
  // Only transpile the entry module. Node resolves imports via createRequire.
  try {
    const { code, map } = await transform(script, {
      sourcefile: name,
      loader: name.toLowerCase().endsWith('.js') ? 'js' : 'ts',
      target: 'node20',
      platform: 'node',
      format: 'cjs',
      tsconfigRaw: {},
      sourcemap: 'external',
      logLevel: 'silent',
    });
    return { code, map, path, displayPath };
  } catch (cause) {
    const diagnostic = (cause as TransformFailure).errors?.[0];
    if (!diagnostic?.location) {
      throw cause;
    }
    const { line, column, lineText } = diagnostic.location;
    throw new SyntaxError(
      `${diagnostic.text}\n${frame(displayPath, lineText, Math.max(1, line), column + 1)}`,
    );
  }
}

function scriptError(
  cause: unknown,
  compiled: Awaited<ReturnType<typeof compile>>,
) {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const sourceMap = new SourceMap(JSON.parse(compiled.map));
  const source = sourceMap.payload.sourcesContent[0];
  let location: string | undefined;
  const stack = error.stack?.replace(
    /midscene-playwright\.cjs:(\d+):(\d+)/g,
    (match, line, column) => {
      const entry = sourceMap.findEntry(Number(line) - 1, Number(column) - 1);
      if (!('originalLine' in entry) || source === undefined) {
        return match;
      }
      const row = entry.originalLine + 1;
      const col = entry.originalColumn + 1;
      const path = compiled.displayPath;
      location ??= frame(
        path,
        source.split(/\r?\n/)[entry.originalLine] ?? '',
        row,
        col,
      );
      return `${path}:${row}:${col}`;
    },
  );
  const failure = new Error(
    `Playwright script failed at ${location ?? compiled.displayPath}\n${error.message}`,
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

function loadScript(compiled: Awaited<ReturnType<typeof compile>>) {
  try {
    // Same trust boundary as project configuration. This is not a sandbox.
    const load = compileFunction(
      compiled.code,
      ['module', 'exports', 'require', '__filename', '__dirname'],
      { filename: 'midscene-playwright.cjs' },
    );
    const mod = { exports: {} as { default?: PlaywrightScript } };
    load(
      mod,
      mod.exports,
      createRequire(compiled.path),
      compiled.path,
      dirname(compiled.path),
    );
    const run = mod.exports.default;
    if (typeof run !== 'function')
      throw new TypeError(
        'Playwright script must export a default function (for example: export default async ({ page, context, expect, signal, params }) => { ... }).',
      );
    return run;
  } catch (error) {
    throw scriptError(error, compiled);
  }
}

async function record(
  agent: PlaywrightTestRunnerAgent,
  title: string,
  content?: string,
) {
  try {
    if (content) await agent.recordToReport?.(title, { content });
    else await agent.recordToReport?.(title);
  } catch {
    // A failed capture must not replace the script result or mapped error.
    warn('Unable to capture the Playwright step screenshot.');
  }
}

export const playwrightNode: AgentTestRunnerNodeDefinition<PlaywrightNodeInput> =
  {
    name: 'playwright',
    title: 'Run a Playwright script',
    description:
      'Run a Playwright script or an AI intent. auto-fallback (default) recovers eligible script runtime failures with intent.',
    stringInputKey: 'script',
    inputSchema: playwrightInputSchema,
    async execute(agent, input, executionContext) {
      const { signal, sourceFile } = executionContext;
      throwIfAborted(signal, 'playwright');
      const driver = requirePlaywrightAgent(agent);
      const page = driver.interface.underlyingPage;
      const strategy = strategySchema.parse(
        input.strategy ??
          driver.testRunner?.playwrightStrategy ??
          'auto-fallback',
      );
      const aiIntent =
        strategy === 'script-only' ? undefined : input.intent?.trim();
      let reportTitle = input.intent;
      let runtimeError: Error | undefined;
      try {
        if (strategy === 'ai-only') {
          if (!aiIntent) throw new TypeError(missingIntent);
          reportTitle = `AI intent failed: ${aiIntent}`;
          await runIntent(driver, aiIntent, signal);
          reportTitle = `AI intent succeeded: ${aiIntent}`;
          return { summary: reportTitle };
        }
        if ((input.script === undefined) === (input.file === undefined)) {
          throw new TypeError(missingScriptOrFile);
        }
        const [compiled, { expect }] = await Promise.all([
          compile(input, sourceFile),
          import('playwright/test'),
        ]);
        throwIfAborted(signal, 'playwright');
        const run = loadScript(compiled);
        const context = page.context();
        try {
          const data = await run({
            page,
            context,
            params: input.params ? structuredClone(input.params) : {},
            expect,
            signal,
          });
          throwIfAborted(signal, 'playwright');
          return { summary: input.intent ?? 'Ran Playwright script', data };
        } catch (error) {
          throwIfAborted(signal, 'playwright');
          if (error instanceof Error) runtimeError = error;
          const failure = scriptError(error, compiled);
          if (!aiIntent) throw failure;
          const diagnostic = describeScriptFailure(error);
          if (!diagnostic) throw failure;

          const canRecover = () =>
            !page.isClosed() && driver.interface.underlyingPage === page;
          if (!canRecover()) throw failure;
          await record(
            driver,
            `Playwright failed: ${aiIntent}`,
            diagnostic.detail,
          );
          throwIfAborted(signal, 'playwright');
          if (!canRecover()) throw failure;

          reportTitle = `AI fallback failed: ${aiIntent}`;
          await recoverAction(
            driver,
            aiIntent,
            diagnostic.detail,
            signal,
            failure,
          );
          runtimeError = undefined;
          reportTitle = `AI fallback succeeded: ${aiIntent}`;
          return { summary: `${reportTitle} (${diagnostic.reason})` };
        }
      } finally {
        // Keep the capture in this Step and never record an unrelated tab.
        if (
          !signal.aborted &&
          (!aiIntent || driver.interface.underlyingPage === page)
        ) {
          await recordPlaywrightStep(
            driver,
            reportTitle ? { ...input, intent: reportTitle } : input,
            runtimeError,
            executionContext,
          );
        }
      }
    },
  };
