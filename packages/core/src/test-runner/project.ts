import type {
  NodeScopeTeardown,
  WorkflowDocumentRunResult,
} from './engine/types';
import type { WorkflowError } from './errors';
import type { NodeDefinition } from './node/types';
import type { CollectedCase } from './parser/types';

type Awaitable<T> = T | Promise<T>;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface TestFileSelection {
  include: readonly string[];
  exclude?: readonly string[];
}

export interface TestTagSelection {
  include?: readonly string[];
  exclude?: readonly string[];
}

export interface RetryPolicyConfig {
  readonly count: number;
  readonly scope?: 'case' | 'document';
  readonly backoffMs?: number;
  readonly backoffFactor?: number;
  /** Proportional random jitter in [0, 1] applied to backoff delay (default 0.2). */
  readonly backoffJitter?: number;
}
export type RetryOption = number | RetryPolicyConfig;

export function resolveRetryPolicy(
  value: unknown = 0,
  label = 'Workflow document retry',
): Required<RetryPolicyConfig> {
  const structured =
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const policy: Record<string, unknown> = structured
    ? (value as Record<string, unknown>)
    : { count: value };
  const {
    count,
    scope = 'case',
    backoffMs = 0,
    backoffFactor = 1,
    backoffJitter = 0.2,
  } = policy;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
    throw new TypeError(
      `${label}${structured ? '.count' : ''} must be a non-negative integer.`,
    );
  if (scope !== 'case' && scope !== 'document')
    throw new TypeError(`${label}.scope must be case or document.`);
  if (
    typeof backoffMs !== 'number' ||
    !Number.isFinite(backoffMs) ||
    backoffMs < 0
  )
    throw new TypeError(
      `${label}.backoffMs must be a non-negative finite number.`,
    );
  if (
    typeof backoffFactor !== 'number' ||
    !Number.isFinite(backoffFactor) ||
    backoffFactor < 1
  )
    throw new TypeError(`${label}.backoffFactor must be a finite number >= 1.`);
  if (
    typeof backoffJitter !== 'number' ||
    !Number.isFinite(backoffJitter) ||
    backoffJitter < 0 ||
    backoffJitter > 1
  )
    throw new TypeError(
      `${label}.backoffJitter must be a finite number between 0 and 1.`,
    );
  for (const key of Object.keys(policy))
    if (
      ![
        'count',
        'scope',
        'backoffMs',
        'backoffFactor',
        'backoffJitter',
      ].includes(key)
    )
      throw new TypeError(`${label}.${key} is not supported.`);
  return Object.freeze({
    count,
    scope,
    backoffMs,
    backoffFactor,
    backoffJitter,
  });
}

export function resolveDocumentRetryPolicy(
  cases: readonly CollectedCase[],
  retry: RetryOption,
): Required<RetryPolicyConfig> {
  const policy = resolveRetryPolicy(retry);
  return policy.scope === 'document' &&
    policy.count > 0 &&
    cases.some(({ definition }) => definition.retry === 0)
    ? { ...policy, count: 0 }
    : policy;
}

export interface ExecutionProjectDefinition<TProjectContext = unknown> {
  name: string;
  setup?: ProjectSetupDefinition<TProjectContext>;
  fileSetup?: FileSetupDefinition<unknown, TProjectContext>;
  maxConcurrentFiles?: number;
  /** Project-local Nodes override global Nodes with the same name. */
  nodes?: readonly NodeDefinition<any, any, TProjectContext>[];
  files?: TestFileSelection;
  tags?: TestTagSelection;
  retry?: RetryOption;
  variables?: Readonly<Record<string, JsonValue>>;
}

export interface ResolvedExecutionProject<TProjectContext = unknown> {
  readonly projectId: string;
  readonly name: string;
  readonly setup?: ProjectSetupDefinition<TProjectContext>;
  readonly fileSetup?: FileSetupDefinition<unknown, TProjectContext>;
  readonly maxConcurrentFiles?: number;
  readonly files?: TestFileSelection;
  readonly tags: Readonly<Required<TestTagSelection>>;
  readonly retry: number;
  readonly retryPolicy?: Required<RetryPolicyConfig>;
  readonly variables: Readonly<Record<string, JsonValue>>;
}

/** The document kernel does not consume selection rules or host setup. */
export type WorkflowExecutionProject = Pick<
  ResolvedExecutionProject,
  'projectId' | 'name' | 'retry' | 'retryPolicy'
>;

export interface ProjectSetupContext<TProjectContext = unknown> {
  readonly project: ResolvedExecutionProject<TProjectContext>;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly signal: AbortSignal;
  onTeardown(teardown: ProjectTeardown<TProjectContext>): void;
}

export interface ProjectTeardownContext<TProjectContext = unknown> {
  readonly project: ResolvedExecutionProject<TProjectContext>;
  readonly context: TProjectContext | undefined;
  readonly status: 'success' | 'failed';
  readonly setupError?: WorkflowError;
}

export type ProjectTeardown<TProjectContext = unknown> = (
  ctx: ProjectTeardownContext<TProjectContext>,
) => Awaitable<void>;

export interface ProjectSetupDefinition<TProjectContext = unknown> {
  name: string;
  setup(ctx: ProjectSetupContext<TProjectContext>): Awaitable<TProjectContext>;
}

/** A fresh execution environment for one file, shared by its hooks and Cases. */
export interface FileSetupContext<TProjectContext = unknown> {
  readonly project: ResolvedExecutionProject<TProjectContext>;
  readonly projectContext: TProjectContext | undefined;
  readonly file: {
    readonly documentId: string;
    readonly documentRunId: string;
    readonly sourcePath: string;
  };
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly signal: AbortSignal;
  onTeardown(teardown: () => Awaitable<void>): void;
}

export interface FileSetupDefinition<
  TContext = unknown,
  TProjectContext = unknown,
> {
  name: string;
  /** Complete file context; no automatic merge with projectContext. */
  setup(ctx: FileSetupContext<TProjectContext>): Awaitable<TContext>;
}

export interface DocumentSetupContext<TContext = unknown> {
  readonly project: WorkflowExecutionProject;
  readonly projectContext: TContext | undefined;
  readonly document: {
    readonly documentId: string;
    readonly documentRunId: string;
    readonly sourcePath: string;
    readonly attemptIndex: number;
  };
  readonly signal: AbortSignal;
  /** Runs after authored afterAll steps and Node teardowns, including failed setup. */
  onTeardown(teardown: NodeScopeTeardown): void;
}

export interface DocumentSetupDefinition<TContext = unknown> {
  name: string;
  setup(ctx: DocumentSetupContext<TContext>): Awaitable<TContext>;
  /** Publishes completed facts after resource cleanup; failure never retries actions. */
  onDocumentResult?(
    document: WorkflowDocumentRunResult,
    context: TContext | undefined,
  ): Awaitable<void>;
}
