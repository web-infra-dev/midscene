import { readFile } from 'node:fs/promises';
import { SourceMap, createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { compileFunction } from 'node:vm';
import type { AgentTestRunnerNodeDefinition } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { BuildFailure } from 'esbuild';
import type { BrowserContext, Page } from 'playwright';
import { z } from 'zod/v4';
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
  if (!script?.trim()) throw new Error(`Empty Playwright script: ${path}`);
  const directory = dirname(path);
  const name = basename(path);
  const { build } = await import('esbuild');
  // Let the parser distinguish a function body from a module. A string or
  // comment containing "export default" must not change the execution mode.
  const body = `export default async function playwright({ page, context, expect, signal }) {\n${script}\n}`;
  const displayPath = (file: string) =>
    !input.file && file === name ? inlineName : resolve(directory, file);
  const bundle = (contents: string) =>
    build({
      stdin: {
        contents,
        sourcefile: name,
        resolveDir: directory,
        loader: name.toLowerCase().endsWith('.js') ? 'js' : 'ts',
      },
      absWorkingDir: directory,
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      bundle: true,
      packages: 'external',
      sourcemap: 'external',
      outfile: 'midscene-playwright.cjs',
      write: false,
      logLevel: 'silent',
    });
  let offset = 1;
  try {
    const { outputFiles } = await bundle(body).catch((error: BuildFailure) => {
      if (!/\b(import|export)\b/.test(script)) throw error;
      offset = 0;
      return bundle(script);
    });
    const code = outputFiles.find((file) => file.path.endsWith('.cjs'))?.text;
    const map = outputFiles.find((file) => file.path.endsWith('.map'))?.text;
    if (!code || !map)
      throw new Error(`Missing Playwright script output for ${path}`);
    return { code, map, path, name, offset, displayPath };
  } catch (cause) {
    const diagnostic = (cause as BuildFailure).errors?.[0];
    if (!diagnostic?.location) throw cause;
    const { file, line, column, lineText } = diagnostic.location;
    const originalLine = Math.max(1, line - (file === name ? offset : 0));
    throw new SyntaxError(
      `${diagnostic.text}\n${frame(displayPath(file), lineText, originalLine, column + 1)}`,
    );
  }
}

function scriptError(
  cause: unknown,
  compiled: Awaited<ReturnType<typeof compile>>,
) {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  const sourceMap = new SourceMap(JSON.parse(compiled.map));
  const { sources, sourcesContent } = sourceMap.payload;
  let location: string | undefined;
  const stack = error.stack?.replace(
    /midscene-playwright\.cjs:(\d+):(\d+)/g,
    (match, line, column) => {
      const entry = sourceMap.findEntry(Number(line) - 1, Number(column) - 1);
      if (!('originalLine' in entry)) return match;
      const file = entry.originalSource;
      const source = sourcesContent[sources.indexOf(file)];
      if (source === undefined) return match;
      const row =
        entry.originalLine + 1 - (file === compiled.name ? compiled.offset : 0);
      const col = entry.originalColumn + 1;
      const path = compiled.displayPath(file);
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
    `Playwright script failed at ${location ?? compiled.displayPath(compiled.name)}\n${error.message}`,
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
          expect,
          signal,
        });
        throwIfAborted(signal, 'playwright');
        return { summary: 'Ran Playwright script', data };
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
            await driver.recordToReport('Playwright');
          } catch {
            // A closed page must not replace the script result or mapped error.
            warn('Unable to capture the Playwright step screenshot.');
          }
        }
      }
    },
  };
