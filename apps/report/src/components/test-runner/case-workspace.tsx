import { BugOutlined } from '@ant-design/icons';
import type { TestRunReportDump } from '@midscene/core';
import { Segmented, Tooltip } from 'antd';
import { type ReactNode, useEffect, useState } from 'react';
import type { PlaywrightTasks } from '../../types';
import { AttemptSelect } from './attempt-select';
import { RunnerAttemptTimeline } from './attempt-timeline';
import { CaseWorkspaceHeader } from './case-workspace-header';
import {
  getCaseNotRunReason,
  getCaseWorkspaceDocument,
} from './case-workspace-model';
import { ErrorCards } from './error-card';
import { RunnerEvidenceInspector } from './evidence-inspector';
import { RunnerExecutionPanel } from './execution-panel';
import {
  type ReportIssue,
  type ReportIssues,
  collectReportIssues,
  getCaseIssues,
  getProjectIssues,
  getRunIssues,
} from './issues';
import type { RunnerCaseView, RunnerVisualIndex } from './model';
import { getRunnerCaseStepTargets } from './model';
import { getReportShortcut } from './report-shortcuts';
import { StudioIcon } from './studio-primitives';
import { useCaseWorkspace } from './use-case-workspace';

export function CaseWorkspace({
  item,
  standaloneRun,
  issues,
  visualIndex,
  reports,
  initialStepId,
  renderAgentReport,
  onBack,
  backLabel,
  caseNavigation,
  onNavigateCase,
}: {
  item: RunnerCaseView;
  standaloneRun?: TestRunReportDump;
  issues?: ReportIssues;
  visualIndex: RunnerVisualIndex;
  reports: PlaywrightTasks[];
  initialStepId?: string;
  renderAgentReport(reports: PlaywrightTasks[]): ReactNode;
  onBack(): void;
  backLabel: string;
  caseNavigation?: ReactNode;
  onNavigateCase?(direction: -1 | 1): void;
}): JSX.Element {
  const [showTimeline, setShowTimeline] = useState(true);
  const [executionView, setExecutionView] = useState<'visual' | 'yaml'>(
    'visual',
  );
  const {
    activeFrame,
    activePosition,
    inspectorTab,
    lockedFrameKey,
    positionedFrames,
    previewFrameKey,
    selectedAttempt,
    selectedDocumentAttemptIndex,
    selectedStep,
    selectAttempt,
    selectDocumentAttempt,
    selectFrame,
    selectInspectorTab,
    selectStep,
    setPreviewFrameKey,
    stepGroups,
    workspaceSteps,
    timelineRange,
  } = useCaseWorkspace({ item, initialStepId, visualIndex });
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const action = getReportShortcut(
        event,
        Boolean(
          target?.closest(
            'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="dialog"], dialog, [role="listbox"], [role="menu"], .runner-detail-trace-view',
          ),
        ),
      );
      if (!action) return;
      // Native tab controls retain their arrow-key behavior.
      if (action.startsWith('step') && target?.closest('[role="tablist"]'))
        return;
      if (action === 'case-next' || action === 'case-previous') {
        if (!onNavigateCase) return;
        onNavigateCase(action === 'case-next' ? 1 : -1);
      } else if (action === 'step-next' || action === 'step-previous') {
        const index = selectedStep ? workspaceSteps.indexOf(selectedStep) : -1;
        const next = workspaceSteps[index + (action === 'step-next' ? 1 : -1)];
        if (next) selectStep(next);
      } else {
        onBack();
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onNavigateCase, onBack, selectedStep, workspaceSteps, selectStep]);
  const navigableStepIds = new Set(
    getRunnerCaseStepTargets(item).map(({ step }) => step.id),
  );

  const document = getCaseWorkspaceDocument(
    item,
    selectedAttempt,
    selectedDocumentAttemptIndex,
  );
  const reportIssues =
    issues ??
    collectReportIssues(
      standaloneRun ?? {
        projects: [{ ...item.project, documents: [item.document] }],
      },
    );
  const scopeIds = new Set([
    document.documentRunId ?? document.documentId,
    selectedAttempt?.attemptId,
  ]);
  const otherIssues: ReportIssue[] = [
    ...getCaseIssues(
      reportIssues,
      {
        projectId: item.project.projectId,
        documentId: item.document.documentId,
        caseId: item.testCase.caseId,
      },
      scopeIds,
    ),
    ...(standaloneRun
      ? [
          ...getRunIssues(reportIssues),
          ...getProjectIssues(reportIssues, item.project.projectId),
        ]
      : []),
  ].map((issue) => ({
    ...issue,
    label:
      selectedAttempt && issue.scopeId === selectedAttempt.attemptId
        ? `Case · Attempt ${selectedAttempt!.attemptIndex + 1} · ${issue.label?.split(' · ').at(-1)}`
        : issue.documentId
          ? `Document · ${issue.label?.split(' · ').at(-1)}`
          : issue.label,
  }));
  const plannedStep = selectedStep
    ? [
        ...(document.plan?.beforeAll ?? []),
        ...(item.testCase.plan?.beforeEach ?? []),
        ...(item.testCase.plan?.steps ?? []),
        ...(item.testCase.plan?.afterEach ?? []),
        ...(document.plan?.afterAll ?? []),
      ].find((step) =>
        selectedStep.planStepId
          ? step.id === selectedStep.planStepId
          : step.phase === selectedStep.phase &&
            step.stepIndex === selectedStep.stepIndex &&
            step.node === selectedStep.node,
      )
    : undefined;
  if (
    !workspaceSteps.length &&
    !selectedAttempt &&
    !otherIssues.some((issue) => issue.severity === 'error')
  ) {
    const reason = getCaseNotRunReason(item);
    if (reason)
      otherIssues.push({
        id: `not-started:${item.testCase.caseId}`,
        severity: 'warning',
        code: 'CASE_NOT_STARTED',
        message: reason,
      });
  }

  const hasTimeline = Boolean(timelineRange) && positionedFrames.length > 0;
  const timelineVisible = hasTimeline && showTimeline;
  const timelineHint = !hasTimeline
    ? 'No screenshots available'
    : timelineVisible
      ? 'Hide screenshot timeline'
      : 'Show screenshot timeline';

  return (
    <div className="runner-page runner-case-workspace">
      <CaseWorkspaceHeader
        item={item}
        reports={reports}
        standaloneRun={standaloneRun}
        backLabel={backLabel}
        onBack={onBack}
        caseNavigation={caseNavigation}
        selectedAttempt={selectedAttempt}
        controls={
          <AttemptSelect
            item={item}
            selectedAttempt={selectedAttempt}
            selectedDocumentAttemptIndex={selectedDocumentAttemptIndex}
            onSelectAttempt={selectAttempt}
            onSelectDocumentAttempt={selectDocumentAttempt}
          />
        }
        right={
          <>
            <Segmented
              aria-label="Execution view"
              value={executionView}
              options={[
                { label: 'Visual', value: 'visual' },
                {
                  label: 'YAML',
                  value: 'yaml',
                  disabled:
                    typeof item.document.plan?.sourceYaml?.value !== 'string',
                },
              ]}
              onChange={(value) => setExecutionView(value as 'visual' | 'yaml')}
            />
            <Tooltip
              title={timelineHint}
              trigger={['hover', 'focus']}
              mouseEnterDelay={0}
              mouseLeaveDelay={0}
            >
              <span>
                <button
                  type="button"
                  className="runner-icon-button"
                  aria-label="Screenshot timeline"
                  aria-pressed={timelineVisible}
                  disabled={!hasTimeline}
                  onClick={() => setShowTimeline((value) => !value)}
                >
                  <StudioIcon name="film" />
                </button>
              </span>
            </Tooltip>
          </>
        }
      >
        <ErrorCards
          compact
          issues={otherIssues}
          label="Other issues"
          navigableStepIds={navigableStepIds}
        />
      </CaseWorkspaceHeader>

      {workspaceSteps.length > 0 ||
      item.testCase.attempts.length > 1 ||
      (item.document.attempts?.length ?? 0) > 1 ? (
        <div className="runner-detail-debug-workbench">
          <RunnerExecutionPanel
            visualIndex={visualIndex}
            groups={stepGroups}
            issues={reportIssues.nodes}
            selectedStepId={selectedStep?.id}
            timeline={
              timelineVisible && timelineRange ? (
                <RunnerAttemptTimeline
                  attempt={timelineRange}
                  frames={positionedFrames}
                  selectedStepId={selectedStep?.id}
                  previewFrameKey={previewFrameKey}
                  lockedFrameKey={lockedFrameKey}
                  variant="detail"
                  onPreview={setPreviewFrameKey}
                  onSelectFrame={selectFrame}
                />
              ) : undefined
            }
            view={executionView}
            onViewChange={setExecutionView}
            sourcePath={item.document.sourcePath}
            sourceYaml={item.document.plan?.sourceYaml}
            caseIndex={item.testCase.caseIndex}
            onSelect={selectStep}
          >
            {selectedStep ? (
              <RunnerEvidenceInspector
                key={`${selectedAttempt?.attemptId ?? 'document'}:${selectedStep.id}`}
                item={item}
                stepNumber={
                  workspaceSteps.findIndex(
                    (entry) => entry.id === selectedStep.id,
                  ) + 1
                }
                onPrevious={
                  workspaceSteps.indexOf(selectedStep) > 0
                    ? () =>
                        selectStep(
                          workspaceSteps[
                            workspaceSteps.indexOf(selectedStep) - 1
                          ],
                        )
                    : undefined
                }
                onNext={
                  workspaceSteps.indexOf(selectedStep) <
                  workspaceSteps.length - 1
                    ? () =>
                        selectStep(
                          workspaceSteps[
                            workspaceSteps.indexOf(selectedStep) + 1
                          ],
                        )
                    : undefined
                }
                attempt={selectedAttempt}
                step={selectedStep}
                plannedStep={plannedStep}
                issues={reportIssues.nodes.get(selectedStep.id)}
                navigableStepIds={navigableStepIds}
                activeFrame={activeFrame}
                activePosition={activePosition}
                tab={inspectorTab}
                reports={reports}
                renderAgentReport={renderAgentReport}
                onTabChange={selectInspectorTab}
              />
            ) : (
              <div className="runner-select-step-hint">
                <BugOutlined />
                {workspaceSteps.length
                  ? 'Select a Step to inspect its evidence and runtime data.'
                  : 'No steps were recorded in this Attempt.'}
              </div>
            )}
          </RunnerExecutionPanel>
        </div>
      ) : null}
    </div>
  );
}
