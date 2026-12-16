import { fileURLToPath } from 'node:url';
import type { NodeExecutionContext } from '@midscene/test';
import {
  defineFileSetup,
  defineProjectSetup,
  defineTestProject,
} from '@midscene/test/config';
import { createMidsceneNodes } from '@midscene/test/midscene';
import { PlaywrightAgent } from '@midscene/web/playwright/agent';
import { config as loadEnv } from 'dotenv';
import { type Browser, type Page, chromium } from 'playwright';
import { resolveDisplayScale } from './display-scale';
import { createTodoNodes } from './nodes/todo';

loadEnv({ path: fileURLToPath(new URL('.env', import.meta.url)) });

interface FileContext {
  page: Page;
  screenshotShrinkFactor: number;
  agent?: PlaywrightAgent;
}

interface ProjectContext {
  browser: Browser;
  deviceScaleFactor: number;
  screenshotShrinkFactor: number;
}

// Create the Agent on first use; reuse it within this file.
const getAgent = ({ context }: NodeExecutionContext<unknown, FileContext>) => {
  context.agent ??= new PlaywrightAgent(context.page, {
    screenshotShrinkFactor: context.screenshotShrinkFactor,
  });
  return context.agent;
};

// Once per project: keep the shared Browser until every file has cleaned up.
const setup = defineProjectSetup<ProjectContext>({
  name: 'web',
  async setup({ env, onTeardown }) {
    const headless = env.HEADLESS !== 'false';
    const browser = await chromium.launch({ headless });
    onTeardown(() => browser.close());
    const scale = await resolveDisplayScale(browser, headless, env);
    return { browser, ...scale };
  },
});

// Before each file's beforeAll: create its session, page, and Node context.
const fileSetup = defineFileSetup<FileContext, ProjectContext>({
  name: 'web-file',
  async setup({ projectContext, signal, onTeardown }) {
    if (!projectContext)
      throw new Error('Web Project setup did not create a browser.');
    const { browser, deviceScaleFactor, screenshotShrinkFactor } =
      projectContext;
    const browserContext = await browser.newContext({ deviceScaleFactor });
    onTeardown(() => browserContext.close());
    signal.throwIfAborted();
    const page = await browserContext.newPage();
    const context: FileContext = { page, screenshotShrinkFactor };
    onTeardown(async () => {
      await context.agent?.destroy();
    });
    return context;
  },
});

export default defineTestProject<FileContext, ProjectContext>({
  projects: [
    {
      name: 'web',
      setup,
      fileSetup,
      files: { include: ['cases/**/*.{yaml,yml}'] },
    },
  ],
  nodes: [
    ...createTodoNodes<FileContext>({ getPage: (context) => context.page }),
    ...createMidsceneNodes<FileContext>({
      agentClass: PlaywrightAgent,
      getAgent,
    }),
  ],
  test: { maxConcurrentFiles: 1, bail: 1, testTimeout: 600_000 },
});
