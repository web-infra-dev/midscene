import { readFile } from 'node:fs/promises';
import { SourceMap, createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { TransformFailure } from 'esbuild';
import type { BrowserContext, Page } from 'playwright';
import { z } from 'zod/v4';
import { describeActionFailure, recoverAction } from './fallback';
import type { PlaywrightTestRunnerAgent } from './types';
import { requirePlaywrightAgent, throwIfAborted } from './utils';

const warn = getDebug('playwright:script', { console: true });

export interface PlaywrightScriptContext {
  page: Page;
  context: BrowserContext;
  expect: typeof import('playwright/test').expect;
  signal: AbortSignal;
}

export type PlaywrightScript = (ctx: PlaywrightScriptContext) => unknown;

/** Contextually type the callback in both JavaScript and TypeScript editors. */
export function definePlaywrightScript<T>(
  run: (ctx: PlaywrightScriptContext) => T,
) {
  return run;
}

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
    aiFallback: z
      .boolean()
      .optional()
      .describe(
        'On a Playwright UI action failure, let the Agent complete the intent once. Off by default. Recovery returns no script data.',
      ),
    script: z
      .string()
      .regex(/\S/)
      .optional()
      .describe(
        'Inline JavaScript or TypeScript with page, context, expect and signal.',
      ),
    file: z
      .string()
      .regex(/\.[jt]s$/i)
      .optional()
      .describe(
        'Path to a .js or .ts script, relative to the workflow YAML file.',
      ),
  })
  .refine(
    ({ script, file }) => (script === undefined) !== (file === undefined),
    {
      message: 'Specify exactly one of playwright.script or playwright.file.',
    },
  )
  .refine(({ aiFallback, intent }) => !aiFallback || !!intent, {
    path: ['intent'],
    message: 'playwright.aiFallback requires a nonempty playwright.intent.',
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
  // Let the parser distinguish a function body from a module. A string or
  // comment containing "export default" must not change the execution mode.
  const body = `export default async function playwright({ page, context, expect, signal }) {\n${script}\n}`;
  const displayPath = input.file ? path : inlineName;
  // Only transpile the entry script. Node resolves imports via createRequire.
  const transpile = async (contents: string, offset: number) => {
    try {
      const { code, map } = await transform(contents, {
        sourcefile: name,
        loader: name.toLowerCase().endsWith('.js') ? 'js' : 'ts',
        target: 'node20',
        platform: 'node',
        format: 'cjs',
        tsconfigRaw: {},
        sourcemap: 'external',
        logLevel: 'silent',
      });
      return { code, map, path, offset, displayPath };
    } catch (cause) {
      const diagnostic = (cause as TransformFailure).errors?.[0];
      if (!diagnostic?.location) {
        throw cause;
      }
      const { line, column, lineText } = diagnostic.location;
      const originalLine = Math.max(1, line - offset);
      throw new SyntaxError(
        `${diagnostic.text}\n${frame(displayPath, lineText, originalLine, column + 1)}`,
      );
    }
  };
  return transpile(body, 1).catch((error) => {
    if (
      !(error instanceof SyntaxError) ||
      !/\b(import|export)\b/.test(script)
    ) {
      throw error;
    }
    return transpile(script, 0);
  });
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
      const row = entry.originalLine + 1 - compiled.offset;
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
        'Expected a default export of a Playwright script function.',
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
      'Run trusted Playwright actions and assertions. Supply exactly one of script or file.',
    stringInputKey: 'script',
    inputSchema: playwrightInputSchema,
    async execute(agent, input, { signal, sourceFile }) {
      throwIfAborted(signal, 'playwright');
      const driver = requirePlaywrightAgent(agent);
      const page = driver.interface.underlyingPage;
      let reportTitle = input.intent ?? 'Playwright';
      try {
        const [compiled, { expect }] = await Promise.all([
          compile(input, sourceFile),
          import('playwright/test'),
        ]);
        throwIfAborted(signal, 'playwright');
        const run = loadScript(compiled);
        const context = page.context();
        try {
          const data = await run({ page, context, expect, signal });
          throwIfAborted(signal, 'playwright');
          return { summary: input.intent ?? 'Ran Playwright script', data };
        } catch (error) {
          throwIfAborted(signal, 'playwright');
          const failure = scriptError(error, compiled);
          if (!input.aiFallback || !input.intent) throw failure;
          const diagnostic = describeActionFailure(error);
          if (!diagnostic) throw failure;

          // Playwright does not identify the page in the error. Only hand
          // off when the original page is the sole candidate in its context.
          const canRecover = () =>
            !page.isClosed() &&
            driver.interface.underlyingPage === page &&
            context.pages().length === 1;
          if (!canRecover()) throw failure;
          await record(
            driver,
            `Playwright failed: ${input.intent}`,
            diagnostic.detail,
          );
          throwIfAborted(signal, 'playwright');
          if (!canRecover()) throw failure;

          reportTitle = `AI fallback failed: ${input.intent}`;
          await recoverAction(
            driver,
            input.intent,
            diagnostic.detail,
            signal,
            failure,
          );
          reportTitle = `AI fallback succeeded: ${input.intent}`;
          return { summary: `${reportTitle} (${diagnostic.reason})` };
        }
      } finally {
        // Keep the capture in this Step and never record an unrelated tab.
        if (
          !signal.aborted &&
          (!input.aiFallback || driver.interface.underlyingPage === page)
        ) {
          await record(driver, reportTitle);
        }
      }
    },
  };
