import type { TestRunReportValue } from '../../test-run-report';
import type { StepReferenceField } from '../step-references';

export type DurationInput = number;

export interface StepMetaInput {
  name?: string;
  timeout?: DurationInput;
  'continue-on-error'?: boolean;
}

export interface NormalizedStepMeta {
  name?: string;
  /** Optional author location supplied by an input adapter; coordinates are one-based. */
  sourceLocation?: { line: number; column: number };
  /** Input adapter requests the legacy raw-result view, including unnamed values. */
  captureResult?: boolean;
  timeoutMs?: number;
  continueOnError: boolean;
  resultName?: string;
}

export type StepValue = string | Record<string, unknown>;

export type StepInput = Record<string, unknown>;

export interface CaseInput {
  name?: string;
  tags?: readonly string[];
  steps: readonly StepInput[];
}

export interface WorkflowDocumentDefinition {
  beforeAll?: readonly StepInput[];
  beforeEach?: readonly StepInput[];
  cases: readonly CaseDefinition[];
  afterEach?: readonly StepInput[];
  afterAll?: readonly StepInput[];
}

export interface CaseDefinition<TStep = StepInput> {
  name: string;
  tags?: readonly string[];
  retry?: number;
  steps: readonly TStep[];
}

export interface NormalizedStep {
  /** Absolute author file for resolving relative resources at execution time. */
  sourceFile?: string;
  node: string;
  /** Canonical name for display. The original name still selects the implementation. */
  aliasFor?: string;
  input: Record<string, unknown>;
  /** Author input before variable resolution, retained only for the safe plan snapshot. */
  templateInput?: Record<string, unknown>;
  /** Authored reference spans, with static substitutions retained as literal text. */
  stepReferences?: readonly StepReferenceField[];
  meta: NormalizedStepMeta;
}

/** Adapter-only policy; native Case inputs do not expose this switch. */
export type NormalizedCaseDefinition = CaseDefinition<NormalizedStep> & {
  onFailure?: 'continue' | 'stop-document';
};

export interface WorkflowDocumentSource {
  projectId: string;
  projectName?: string;
  sourcePath: string;
  absolutePath: string;
  /** Repeated occurrences of this path are distinct logical invocations. */
  invocationIndex?: number;
}

export interface CollectedCase {
  caseId: string;
  projectId: string;
  sourcePath: string;
  caseIndex: number;
  definition: NormalizedCaseDefinition;
}

export interface CollectedWorkflowDocument {
  documentId: string;
  projectId: string;
  sourcePath: string;
  /** Report source snapshot, captured before resolving variables. */
  sourceYaml?: TestRunReportValue;
  lifecycle: CollectedDocumentLifecycle;
  cases: readonly CollectedCase[];
}

export interface CollectedDocumentLifecycle {
  beforeAll: readonly NormalizedStep[];
  beforeEach: readonly NormalizedStep[];
  afterEach: readonly NormalizedStep[];
  afterAll: readonly NormalizedStep[];
}
