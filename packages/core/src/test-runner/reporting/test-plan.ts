import type {
  TestRunReportCasePlan,
  TestRunReportDocumentPlan,
  TestRunReportPlannedStep,
  TestRunReportStepPhase,
} from '../../test-run-report';
import type {
  CollectedWorkflowDocument,
  NormalizedStep,
} from '../parser/types';
import { sanitizeReportText, sanitizeReportValue } from './sanitize';

export function reportStepTitle(node: string, value: unknown) {
  const input = value as Record<string, unknown> | undefined;
  const intent =
    node === 'playwright' && typeof input?.intent === 'string'
      ? input.intent.trim()
      : undefined;
  const candidate =
    intent ||
    (input?.prompt ?? input?.script ?? input?.scenario ?? input?.title);
  const title =
    typeof candidate === 'string'
      ? candidate
      : candidate &&
          typeof candidate === 'object' &&
          'prompt' in candidate &&
          typeof candidate.prompt === 'string'
        ? candidate.prompt
        : undefined;
  return title ? sanitizeReportText(title, 240) : undefined;
}

export function buildTestRunReportPlan(
  document: CollectedWorkflowDocument,
  options: {
    selectedCaseIds?: readonly string[];
    defaultTimeoutMs?: number;
    retry?: TestRunReportDocumentPlan['retry'];
  } = {},
): TestRunReportDocumentPlan {
  const selected = new Set(
    options.selectedCaseIds ?? document.cases.map((c) => c.caseId),
  );
  const steps = (
    items: readonly NormalizedStep[],
    phase: TestRunReportStepPhase,
    owner: string,
  ): TestRunReportPlannedStep[] =>
    items.map((step, stepIndex) => {
      const input = step.templateInput ?? step.input;
      const title = reportStepTitle(step.aliasFor ?? step.node, input);
      return {
        id: `${document.documentId}:${owner}:${phase}:${stepIndex}`,
        phase,
        stepIndex,
        node: step.aliasFor ?? step.node,
        ...(step.aliasFor && step.aliasFor !== step.node
          ? { sourceNode: step.node }
          : {}),
        ...(title ? { title } : {}),
        input: sanitizeReportValue(input),
        inputMode: step.templateInput ? 'template' : 'resolved',
        ...((step.meta.timeoutMs ?? options.defaultTimeoutMs) === undefined
          ? {}
          : { timeoutMs: step.meta.timeoutMs ?? options.defaultTimeoutMs }),
        continueOnError: step.meta.continueOnError,
      };
    });
  const cases: TestRunReportCasePlan[] = document.cases.map((item) => ({
    caseId: item.caseId,
    name: item.definition.name,
    caseIndex: item.caseIndex,
    selected: selected.has(item.caseId),
    tags: [...(item.definition.tags ?? [])],
    ...(item.definition.onFailure
      ? { onFailure: item.definition.onFailure }
      : {}),
    beforeEach: steps(document.lifecycle.beforeEach, 'beforeEach', item.caseId),
    steps: steps(item.definition.steps, 'steps', item.caseId),
    afterEach: steps(document.lifecycle.afterEach, 'afterEach', item.caseId),
  }));
  return {
    documentId: document.documentId,
    sourcePath: document.sourcePath,
    ...(document.sourceYaml
      ? { sourceYaml: structuredClone(document.sourceYaml) }
      : {}),
    retry: {
      scope: options.retry?.scope ?? 'case',
      count: options.retry?.count ?? 0,
    },
    beforeAll: steps(document.lifecycle.beforeAll, 'beforeAll', 'document'),
    cases,
    afterAll: steps(document.lifecycle.afterAll, 'afterAll', 'document'),
  };
}
