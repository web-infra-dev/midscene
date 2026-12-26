import type {
  TestRunReportDocument,
  TestRunReportProject,
} from '@midscene/core';

/** Keep unexecuted plans in the overview without manufacturing execution data. */
export function getReportDocuments(
  project: TestRunReportProject,
): TestRunReportDocument[] {
  const documents = [...project.documents];
  const plans = project.plans ?? [];
  const represented = new Set<string>();
  for (const document of documents) {
    represented.add(document.documentId);
    if (document.logicalDocumentId !== undefined)
      represented.add(document.logicalDocumentId);
    if (document.plan) represented.add(document.plan.documentId);
  }
  const firstPlanIndex = new Map<string, number>();
  for (const [index, plan] of plans.entries()) {
    if (firstPlanIndex.has(plan.documentId)) continue;
    firstPlanIndex.set(plan.documentId, index);
    if (represented.has(plan.documentId)) continue;
    documents.push({
      documentId: plan.documentId,
      sourcePath: plan.sourcePath,
      plan,
      status: 'success',
      executionStatus: 'not-run',
      beforeAll: [],
      afterAll: [],
      cases: plan.cases
        .filter((item) => item.selected)
        .map((item) => ({
          caseId: item.caseId,
          name: item.name,
          caseIndex: item.caseIndex,
          plan: item,
          status: 'not-run',
          notRunReason: project.lifecycle?.setupError
            ? 'project-setup-failed'
            : 'File did not run.',
          attempts: [],
        })),
    });
  }
  return documents.map((document) => {
    // Either ID can match. Preserve the first match in project plan order.
    const plan =
      document.plan ??
      plans[
        Math.min(
          firstPlanIndex.get(document.documentId) ?? plans.length,
          firstPlanIndex.get(
            document.logicalDocumentId ?? document.documentId,
          ) ?? plans.length,
        )
      ];
    if (!plan) return document;
    const caseIds = new Set(document.cases.map((item) => item.caseId));
    const missing = plan.cases.filter(
      (item) => item.selected && !caseIds.has(item.caseId),
    );
    if (!missing.length && document.plan) return document;
    return {
      ...document,
      plan,
      cases: [
        ...document.cases,
        ...missing.map((item) => ({
          caseId: item.caseId,
          name: item.name,
          caseIndex: item.caseIndex,
          plan: item,
          status: 'not-run' as const,
          notRunReason: project.lifecycle?.setupError
            ? 'project-setup-failed'
            : 'File did not execute this Case.',
          attempts: [],
        })),
      ],
    };
  });
}
