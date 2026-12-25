import type { Agent } from '@midscene/core/agent';
import type { BrowserContext, Page } from 'playwright';
import type {
  CookieProfileContext,
  WebNodeContext,
} from '../../common/test-runner/cookies';
import type { WebTestRunnerOptions } from '../../common/test-runner/driver';

type Awaitable<T> = T | Promise<T>;

export type PlaywrightCookie = Parameters<
  BrowserContext['addCookies']
>[0][number];
/** Runtime resources supplied by the test runner to Playwright Nodes. */
export type PlaywrightNodeContext<TContext> = WebNodeContext<TContext>;

/** Context passed to a configured Playwright cookie profile resolver. */
export type PlaywrightCookieProfileContext<TContext> =
  CookieProfileContext<TContext>;

export const playwrightStrategies = [
  'auto-fallback',
  'script-only',
  'ai-only',
] as const;

export type PlaywrightStrategy = (typeof playwrightStrategies)[number];

/** Dependencies and source resolvers used by the Playwright preset Nodes. */
export interface PlaywrightTestRunnerOptions
  extends WebTestRunnerOptions<PlaywrightTestRunnerAgent> {
  /**
   * Default execution strategy for `playwright` steps that do not set
   * `strategy` explicitly. Defaults to `'auto-fallback'`, which runs the
   * script first and falls back to AI `intent` only on eligible runtime
   * failures (script read, compile, load, and assertion errors are not
   * recovered).
   */
  playwrightStrategy?: PlaywrightStrategy;
  /**
   * Send runtime failures, intent and screenshots to the insight model.
   * Unset by default (only opted-in steps). Explicit false blocks all steps.
   */
  analyzeOnFailure?: boolean;
  /**
   * Return the environment used by setCookies. Defaults to process.env when
   * omitted.
   */
  getEnv?(
    ctx: PlaywrightNodeContext<PlaywrightTestRunnerAgent>,
  ): Awaitable<Readonly<Record<string, string | undefined>>>;
  /** Resolve a named cookie profile without placing cookie values in YAML. */
  getCookieProfile?(
    input: PlaywrightCookieProfileContext<PlaywrightTestRunnerAgent>,
  ): Awaitable<readonly PlaywrightCookie[]>;
  /**
   * Resolve a storage-state reference to a file path. References are resolved
   * from process.cwd() when omitted.
   */
  resolveStorageStatePath?(
    path: string,
    ctx: PlaywrightNodeContext<PlaywrightTestRunnerAgent>,
  ): Awaitable<string>;
}

/** The runtime resources used by Playwright Agent Nodes. */
export interface PlaywrightTestRunnerAgent
  extends Partial<
    Pick<
      Agent,
      'act' | 'aiAct' | 'getUIContext' | 'recordToReport' | 'modelConfigManager'
    >
  > {
  taskExecutor?: Pick<Agent['taskExecutor'], '_runFailureAnalysis'>;
  interface: { underlyingPage: Page };
  readonly testRunner?: PlaywrightTestRunnerOptions;
}
