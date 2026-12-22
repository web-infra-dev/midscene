import { readFile } from 'node:fs/promises';
import { SourceMap, createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { TransformFailure } from 'esbuild';
import type { BrowserContext, Page } from 'playwright';
import { z } from 'zod/v4';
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

export const playwrightInputSchema = z
  .strictObject({
    intent: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'What this step should accomplish. Shown in the report and screenshot title.',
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
        'Inline JavaScript or TypeScript with page, context, expect, signal and params.',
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
  );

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
  // The inner scope lets existing scripts keep a local `const params`.
  const body = `export default async function playwright({ page, context, expect, signal, params }) { {\n${script}\n} }`;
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
      let compiled: Awaited<ReturnType<typeof compile>> | undefined;
      try {
        const [source, { expect }] = await Promise.all([
          compile(input, sourceFile),
          import('playwright/test'),
        ]);
        compiled = source;
        throwIfAborted(signal, 'playwright');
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
        const data = await run({
          page,
          context: page.context(),
          params: input.params ? structuredClone(input.params) : {},
          expect,
          signal,
        });
        throwIfAborted(signal, 'playwright');
        return { summary: input.intent ?? 'Ran Playwright script', data };
      } catch (error) {
        throwIfAborted(signal, 'playwright');
        if (!compiled) throw error;
        throw scriptError(error, compiled);
      } finally {
        // Record inside the Step while the Test Runner's trace listener is active.
        if (
          !signal.aborted &&
          'recordToReport' in driver &&
          typeof driver.recordToReport === 'function'
        ) {
          try {
            await driver.recordToReport(input.intent ?? 'Playwright');
          } catch {
            // A closed page must not replace the script result or mapped error.
            warn('Unable to capture the Playwright step screenshot.');
          }
        }
      }
    },
  };
