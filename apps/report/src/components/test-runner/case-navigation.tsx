import { SearchOutlined } from '@ant-design/icons';
import { Popover } from 'antd';
import { useRef, useState } from 'react';
import {
  type RunnerCaseView,
  caseRecoveredAfterFailure,
  getCaseFailure,
} from './model';
import { type OverviewProject, projectDisplayName } from './overview-model';
import { StudioIcon } from './studio-primitives';
import { StepStatus, formatDuration } from './view-primitives';

interface CaseNavigationProps {
  caseName?: string;
  projects: readonly OverviewProject[];
  currentCaseKey: string;
  onOpenCase(item: RunnerCaseView, stepId?: string): void;
}

export function CaseNavigation(props: CaseNavigationProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cases = props.projects.flatMap((project) => project.cases);
  if (cases.length < 2) return props.caseName ?? null;
  const query = search.trim().toLocaleLowerCase();
  const projects = props.projects
    .map((project) => ({
      ...project,
      cases: project.cases.filter((item) =>
        `${projectDisplayName(project)} ${item.testCase.name} ${item.document.sourcePath}`
          .toLocaleLowerCase()
          .includes(query),
      ),
    }))
    .filter((project) => project.cases.length);
  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) setSearch('');
      }}
      rootClassName="runner-case-switcher-popover"
      getPopupContainer={(trigger) =>
        trigger.closest<HTMLElement>('.test-runner-report') ?? document.body
      }
      destroyTooltipOnHide
      content={
        <dialog
          open
          className="runner-case-switcher"
          aria-label="All cases"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setOpen(false);
              triggerRef.current?.focus();
            }
          }}
        >
          <label className="runner-switcher-search">
            <SearchOutlined />
            <input
              ref={(input) => input?.focus({ preventScroll: true })}
              aria-label="Jump to case"
              placeholder="Jump to case…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <nav className="runner-switcher-list" aria-label="Cases">
            {projects.map((project) => (
              <section key={project.key}>
                <h3>
                  {projectDisplayName(project)}
                  <span>
                    {
                      project.cases.filter((item) => item.status === 'passed')
                        .length
                    }
                    /{project.cases.length}
                  </span>
                </h3>
                {project.cases.map((item) => (
                  <button
                    type="button"
                    key={item.key}
                    aria-current={
                      item.key === props.currentCaseKey ? 'page' : undefined
                    }
                    aria-label={`Open ${item.testCase.name} in ${projectDisplayName(project)}`}
                    onClick={() => {
                      setOpen(false);
                      if (item.key !== props.currentCaseKey)
                        props.onOpenCase(
                          item,
                          getCaseFailure(item.testCase)?.id,
                        );
                    }}
                  >
                    <StepStatus
                      status={
                        item.status === 'passed' ? 'success' : item.status
                      }
                      recovered={caseRecoveredAfterFailure(item)}
                    />
                    <span
                      className="runner-switcher-name"
                      title={item.testCase.name}
                    >
                      {item.testCase.name}
                    </span>
                    {project.files.length > 1 ? (
                      <small title={item.document.sourcePath}>
                        {item.document.sourcePath.replace(/^cases\//, '')}
                      </small>
                    ) : null}
                    <time>{formatDuration(item.durationMs)}</time>
                  </button>
                ))}
              </section>
            ))}
            {!projects.length ? (
              <p className="runner-switcher-empty">No matching cases</p>
            ) : null}
          </nav>
        </dialog>
      }
    >
      <button
        ref={triggerRef}
        type="button"
        className="runner-case-browse"
        aria-label="View all cases"
        title="View all cases"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {props.caseName ? (
          <span className="runner-case-trigger-title" title={props.caseName}>
            {props.caseName}
          </span>
        ) : null}
        <span className="runner-case-index">
          {cases.findIndex((item) => item.key === props.currentCaseKey) + 1}/
          {cases.length}
        </span>
        <StudioIcon name="down" />
      </button>
    </Popover>
  );
}
