import { WarningFilled } from '@ant-design/icons';
import type {
  TestRunReportDocumentPlan,
  TestRunReportStep,
} from '@midscene/core';
import { Segmented } from 'antd';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { RunnerStepGroup } from './case-workspace-model';
import { revealExecutionStep } from './execution-panel-scroll';
import { ExecutionYaml } from './execution-yaml';
import type { ReportIssues } from './issues';
import {
  type RunnerVisualIndex,
  getStepDisplayName,
  getVisualFrames,
} from './model';
import { StudioIcon } from './studio-primitives';
import { useExecutionSidebar } from './use-execution-sidebar';
import { StepStatus, formatDuration } from './view-primitives';

export function RunnerExecutionPanel({
  visualIndex,
  renderToolbar,
  showToolbar = true,
  groups,
  issues,
  selectedStepId,
  timeline,
  children,
  sourcePath,
  sourceYaml,
  caseIndex = 0,
  view = 'visual',
  onViewChange,
  onSelect,
}: {
  visualIndex?: RunnerVisualIndex;
  showToolbar?: boolean;
  renderToolbar?(viewSwitch: ReactNode): ReactNode;
  groups: readonly RunnerStepGroup[];
  issues?: ReportIssues['nodes'];
  selectedStepId?: string;
  timeline?: ReactNode;
  children?: ReactNode;
  sourcePath?: string;
  sourceYaml?: TestRunReportDocumentPlan['sourceYaml'];
  caseIndex?: number;
  view?: 'visual' | 'yaml';
  onViewChange?(view: 'visual' | 'yaml'): void;
  onSelect(step: TestRunReportStep): void;
}): JSX.Element {
  const displayGroups = useMemo(
    () =>
      ['Setup', 'Steps', 'Teardown']
        .map((label, index) => ({
          label,
          steps: groups
            .flatMap((group) => group.steps)
            .filter((step) =>
              index === 0
                ? ['beforeAll', 'beforeEach'].includes(step.phase)
                : index === 1
                  ? step.phase === 'steps'
                  : ['afterEach', 'afterAll'].includes(step.phase),
            ),
        }))
        .filter((group) => group.steps.length),
    [groups],
  );
  const [closedGroups, setClosedGroups] = useState<Set<string>>(
    () =>
      new Set(
        displayGroups
          .filter(
            (group) =>
              group.label !== 'Steps' &&
              !group.steps.some((step) => step.id === selectedStepId),
          )
          .map((group) => group.label),
      ),
  );
  useEffect(() => {
    const selectedGroup = displayGroups.find((group) =>
      group.steps.some((step) => step.id === selectedStepId),
    );
    if (selectedGroup)
      setClosedGroups((current) => {
        if (!current.has(selectedGroup.label)) return current;
        const next = new Set(current);
        next.delete(selectedGroup.label);
        return next;
      });
  }, [selectedStepId, displayGroups]);
  const [sidebarMode, setSidebarMode] = useState<'list' | 'table' | 'rail'>(
    'list',
  );
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const yaml =
    typeof sourceYaml?.value === 'string' ? sourceYaml.value : undefined;
  const showYaml = view === 'yaml' && yaml !== undefined;
  const steps = useMemo(() => groups.flatMap((group) => group.steps), [groups]);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const executionBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = executionBody.current;
    const header = body
      ?.closest('.runner-case-workspace')
      ?.querySelector('.runner-studio-header');
    if (!body) return;
    const fitSidebar = () => {
      const top = Math.max(
        header?.getBoundingClientRect().bottom ?? 0,
        body.getBoundingClientRect().top,
      );
      body.style.setProperty(
        '--runner-step-sidebar-height',
        `${Math.max(160, window.innerHeight - top)}px`,
      );
    };
    const observer = new ResizeObserver(fitSidebar);
    observer.observe(body);
    if (header) observer.observe(header);
    const filmstrip = body
      .closest('.runner-detail-step-panel')
      ?.querySelector('.runner-filmstrip');
    if (filmstrip) observer.observe(filmstrip);
    window.addEventListener('resize', fitSidebar);
    window.addEventListener('scroll', fitSidebar, true);
    fitSidebar();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fitSidebar);
      window.removeEventListener('scroll', fitSidebar, true);
    };
  }, [Boolean(timeline), showYaml]);
  const listSidebar = useExecutionSidebar(executionBody);
  const tableSidebar = useExecutionSidebar(executionBody, 665);
  const sidebar = sidebarMode === 'table' ? tableSidebar : listSidebar;
  const openingYamlStep = useRef(false);
  const selectedStepFailed = steps.some(
    (step) => step.id === selectedStepId && step.status === 'failed',
  );
  useEffect(() => {
    if (showYaml || !selectedStepId) return;
    let revealFrame: number | undefined;
    // Case navigation restores the main scroll position over two frames.
    // Reveal the selection after that restoration, including on initial entry.
    const frame = window.requestAnimationFrame(() => {
      revealFrame = window.requestAnimationFrame(() => {
        if (executionBody.current && selectedButton.current) {
          revealExecutionStep(
            executionBody.current,
            selectedButton.current,
            selectedStepFailed,
          );
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (revealFrame !== undefined) window.cancelAnimationFrame(revealFrame);
    };
  }, [showYaml, selectedStepId, selectedStepFailed]);
  useEffect(() => {
    if (showYaml || !openingYamlStep.current) return;
    openingYamlStep.current = false;
    selectedButton.current?.focus({ preventScroll: true });
    selectedButton.current?.scrollIntoView({ block: 'nearest' });
    executionBody.current
      ?.querySelector('.runner-detail-evidence-heading')
      ?.scrollIntoView({ block: 'nearest' });
  }, [showYaml, selectedStepId]);
  const viewSwitch = (
    <Segmented
      aria-label="Execution view"
      value={showYaml ? 'yaml' : 'visual'}
      options={[
        { label: 'Visual', value: 'visual' },
        {
          label: 'YAML',
          value: 'yaml',
          disabled: yaml === undefined,
          title:
            yaml === undefined
              ? 'Source YAML is unavailable for this document.'
              : undefined,
        },
      ]}
      onChange={(value) => onViewChange?.(value as 'visual' | 'yaml')}
    />
  );
  return (
    <section className="runner-detail-step-panel" aria-label="Execution">
      {showToolbar ? (
        <div className="runner-detail-panel-heading">
          {renderToolbar ? renderToolbar(viewSwitch) : viewSwitch}
        </div>
      ) : null}
      <div className="runner-execution-content">
        {showYaml ? (
          <section className="runner-execution-yaml" aria-label="Source YAML">
            <strong>{sourcePath}</strong>
            {sourceYaml?.redactedPaths?.length ? (
              <p>Sensitive fields are redacted.</p>
            ) : null}
            {sourceYaml?.truncatedPaths?.length ? (
              <p>Source YAML is truncated.</p>
            ) : null}
            <ExecutionYaml
              source={yaml!}
              steps={steps}
              caseIndex={caseIndex}
              issues={issues}
              onSelect={(step) => {
                openingYamlStep.current = true;
                onSelect(step);
                onViewChange?.('visual');
              }}
            />
          </section>
        ) : null}
        <div className="runner-execution-visual" hidden={showYaml}>
          {timeline}
          <div
            className={`runner-detail-execution-body is-${sidebarMode}${peek ? ' is-peeking' : ''}`}
            ref={executionBody}
            style={sidebar.style}
          >
            <nav
              className="runner-detail-step-scroll"
              aria-label="Execution steps"
              onMouseEnter={() => {
                clearTimeout(peekTimer.current);
                if (sidebarMode === 'rail') setPeek(true);
              }}
              onMouseLeave={() => {
                peekTimer.current = setTimeout(() => setPeek(false), 180);
              }}
              onFocusCapture={() => {
                if (sidebarMode === 'rail') setPeek(true);
              }}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node))
                  setPeek(false);
              }}
            >
              <div className="runner-steps-heading">
                <strong>Steps</strong>
                <button
                  type="button"
                  aria-label={
                    sidebarMode === 'table' ? 'List view' : 'Table view'
                  }
                  aria-pressed={sidebarMode === 'table'}
                  onClick={() =>
                    setSidebarMode((mode) =>
                      mode === 'table' ? 'list' : 'table',
                    )
                  }
                >
                  <StudioIcon
                    name={sidebarMode === 'table' ? 'list' : 'table'}
                  />
                </button>
                <button
                  type="button"
                  aria-label="Collapse steps"
                  aria-pressed={sidebarMode === 'rail'}
                  onClick={() =>
                    setSidebarMode((mode) =>
                      mode === 'rail' ? 'list' : 'rail',
                    )
                  }
                >
                  <StudioIcon name="panel" />
                </button>
              </div>
              {sidebarMode === 'table' ? (
                <div className="runner-step-table-head">
                  <span>#</span>
                  <span />
                  <span>Node</span>
                  <span>Description</span>
                  <span>Tokens</span>
                  <span>Shot</span>
                  <span>Time</span>
                </div>
              ) : null}
              {displayGroups.map((group) => (
                <section className="runner-detail-step-group" key={group.label}>
                  <h3>
                    <button
                      type="button"
                      aria-expanded={!closedGroups.has(group.label)}
                      onClick={() =>
                        setClosedGroups((current) => {
                          const next = new Set(current);
                          if (next.has(group.label)) next.delete(group.label);
                          else next.add(group.label);
                          return next;
                        })
                      }
                    >
                      <StudioIcon
                        name="chevron"
                        style={{
                          transform: closedGroups.has(group.label)
                            ? undefined
                            : 'rotate(90deg)',
                        }}
                      />
                      <span>{group.label}</span>
                      <span>
                        {group.steps.length}
                        {sidebarMode === 'table' && group.label !== 'Steps'
                          ? ' hooks'
                          : ''}
                      </span>
                    </button>
                  </h3>
                  <div
                    className="runner-detail-step-list"
                    hidden={closedGroups.has(group.label)}
                  >
                    {group.steps.map((step) => {
                      const isSelected = selectedStepId === step.id;
                      const shot =
                        sidebarMode === 'table' && visualIndex
                          ? getVisualFrames(
                              step.agentDetails,
                              visualIndex,
                              1,
                            )[0]?.screenshot.base64
                          : undefined;
                      const tokens = step.metrics?.totalTokens;
                      const description =
                        (sidebarMode === 'table'
                          ? step.error?.message
                          : undefined) || getStepDisplayName(step);

                      return (
                        <button
                          type="button"
                          className={isSelected ? 'is-selected' : ''}
                          key={step.id}
                          ref={isSelected ? selectedButton : undefined}
                          aria-pressed={isSelected}
                          onClick={() => onSelect(step)}
                        >
                          <span className="runner-step-number">
                            {steps.indexOf(step) + 1}
                          </span>
                          <StepStatus status={step.status} />
                          <span className="runner-detail-step-copy">
                            <strong>
                              <span
                                className="runner-detail-step-name"
                                title={step.node}
                              >
                                {step.node}
                              </span>
                              {issues
                                ?.get(step.id)
                                ?.some(
                                  (issue) => issue.severity === 'warning',
                                ) ? (
                                <WarningFilled
                                  className="runner-step-warning"
                                  aria-label="Step warning"
                                  title="Step warning"
                                />
                              ) : null}
                              {step.agentDetails?.length ? (
                                <span
                                  className="runner-detail-recording-icon"
                                  role="img"
                                  aria-label="Has recording"
                                />
                              ) : null}
                            </strong>
                            <small title={description}>{description}</small>
                          </span>
                          {sidebarMode === 'table' ? (
                            <>
                              <span className="runner-step-tokens">
                                {tokens
                                  ? new Intl.NumberFormat('en', {
                                      notation: 'compact',
                                      maximumFractionDigits: 1,
                                    }).format(tokens)
                                  : ''}
                              </span>
                              <span className="runner-step-shot">
                                {shot ? (
                                  <img
                                    src={shot}
                                    alt={`Screenshot for ${step.node}`}
                                    loading="lazy"
                                  />
                                ) : null}
                              </span>
                            </>
                          ) : null}
                          <span className="runner-detail-step-tail">
                            <time>
                              {step.status === 'not-run'
                                ? 'Not run'
                                : formatDuration(step.durationMs)}
                            </time>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
              <footer
                className="runner-shortcut-hint"
                aria-label="Keyboard shortcuts"
              >
                <span>
                  <kbd>J</kbd>
                  <kbd>K</kbd> case
                </span>
                <span>
                  <kbd>↑</kbd>
                  <kbd>↓</kbd> step
                </span>
                <span>
                  <kbd>Esc</kbd> back
                </span>
              </footer>
            </nav>
            <div
              className="runner-execution-resize-handle"
              {...sidebar.handleProps}
            />
            {children}
          </div>
        </div>
      </div>
    </section>
  );
}
