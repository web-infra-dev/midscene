import type { z } from 'zod/v4';
import type {
  TestRunReportMetrics,
  TestRunReportStepWarning,
} from '../../test-run-report';
import type {
  Awaitable,
  NodeCaseContext,
  NodeDocumentContext,
  NodeScopeTeardown,
  WorkflowReportSource,
} from '../engine/types';
import type { NormalizedStepMeta } from '../parser/types';

export interface NodeResult<TData = unknown> {
  /** Human-readable summary for reports. */
  summary?: string;

  /** Structured data included in the step result. */
  data?: TData;
}

/** A stable reference from one Runner Step to report detail data. */
export interface NodeReportTrace {
  type: 'midscene-execution';
  executionId: string;
  /** Collected in memory, independently of report artifact I/O. */
  metrics?: TestRunReportMetrics;
}

/** A structured warning attached to the current Step without failing it. */
export type NodeReportWarning = TestRunReportStepWarning;

/** Collects report references produced while the current Step is executing. */
export interface NodeReportCollector {
  addTrace(trace: NodeReportTrace): void;
  /**
   * Attach a structured warning to this Step without marking it as failed.
   *
   * Provided at runtime by the Test Runner; optional only for backward
   * compatibility with custom collectors and test mocks. Identical
   * `(code, title, message)` warnings are deduplicated in first-seen order,
   * truncated to bounded lengths, and capped at 50 unique warnings per Step.
   * Throws `NodeExecutionError` on invalid input or after the Step closes.
   */
  addWarning?(warning: NodeReportWarning): void;
  /** Step timeout in epoch milliseconds. Absent when the Step has no deadline. */
  readonly deadlineAt?: number;
  /** Attach a model suggestion to this Step only. Ignored for successful Steps. */
  setFailureAnalysis?(analysis: string): void;
  /** Read-only capture after the Step settles, independently of resource cleanup.
   * Immutable dumps must freeze inputs before I/O. Other sources must be marked
   * partial. Capture should honor its dedicated cancellation signal.
   */
  onSnapshot(
    capture: (
      signal: AbortSignal,
      traces: readonly NodeReportTrace[],
    ) => Awaitable<WorkflowReportSource>,
  ): void;
}

interface NodeExecutionContextBase<TInput = unknown, TContext = unknown> {
  /** Absolute path of the workflow that defined this step, when file-backed. */
  sourceFile?: string;

  /** The validated node input without `$`. */
  input: TInput;

  /** The normalized engine metadata for this step. */
  $: Readonly<NormalizedStepMeta>;

  /** The timeout and cancellation signal for this step. */
  signal: AbortSignal;

  /** Resources shared by the current workflow document. */
  context: TContext;

  /** Register resource cleanup for the current case attempt or document. */
  onTeardown(teardown: NodeScopeTeardown): void;

  /** Attach stable Agent execution references to the current Step result. */
  report: NodeReportCollector;
}

export type NodeExecutionContext<
  TInput = unknown,
  TContext = unknown,
> = NodeExecutionContextBase<TInput, TContext> &
  (
    | {
        /** The node is running for one case. */
        scope: 'case';

        /** Identity and phase information for the case being executed. */
        case: NodeCaseContext;

        document?: never;
      }
    | {
        /** The node is running for the workflow document. */
        scope: 'document';

        /** Identity and phase information for the document being executed. */
        document: NodeDocumentContext;

        case?: never;
      }
  );

export type NodeExecutionReturn<TData = unknown> =
  // biome-ignore lint/suspicious/noConfusingVoidType: RFC 0001 allows async nodes to resolve without a result.
  Promise<NodeResult<TData> | void> | NodeResult<TData> | void;

export type NodeInputSchema = z.ZodObject;

export interface DefineNodeOptions<
  TInput = unknown,
  TData = unknown,
  TContext = unknown,
> {
  name: string;
  /** Canonical name for display. The original name still selects the implementation. */
  aliasFor?: string;
  title?: string;
  description?: string;
  /** Object field populated by string shorthand. Omit or set false to disable it. */
  stringInputKey?: string | false;
  inputSchema?: NodeInputSchema;
  /** Documentation for output.data. The Runner does not validate output against this schema. */
  outputSchema?: z.ZodType;
  outputDescription?: string;
  execute(
    ctx: NodeExecutionContext<TInput, TContext>,
  ): NodeExecutionReturn<TData>;
}

export type DefineNodeWithSchemaOptions<
  TSchema extends NodeInputSchema,
  TData = unknown,
  TContext = unknown,
> = Omit<
  DefineNodeOptions<z.output<TSchema>, TData, TContext>,
  'inputSchema'
> & {
  inputSchema: TSchema;
};

export interface NodeDefinition<
  TInput = unknown,
  TData = unknown,
  TContext = unknown,
> extends DefineNodeOptions<TInput, TData, TContext> {}

export type NodeDefinitionWithSchema<
  TSchema extends NodeInputSchema,
  TData = unknown,
  TContext = unknown,
> = NodeDefinition<z.output<TSchema>, TData, TContext> & {
  inputSchema: TSchema;
};
