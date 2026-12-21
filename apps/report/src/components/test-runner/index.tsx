import './index.less';
import type { TestRunReportDump } from '@midscene/core';
import { globalThemeConfig, useGlobalPreference } from '@midscene/visualizer';
import { App as AntdApp, ConfigProvider, theme } from 'antd';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlaywrightTasks } from '../../types';
import {
  type RunnerRoute,
  runnerHashForRoute,
} from '../../utils/test-run-report';
import { CaseNavigation } from './case-navigation';
import { CaseWorkspace } from './case-workspace';
import { ErrorCards } from './error-card';
import { collectReportIssues } from './issues';
import {
  type RunnerCaseView,
  buildRunnerStepIndex,
  buildRunnerVisualIndex,
  flattenRunnerCases,
  getRunnerHealth,
} from './model';
import {
  type RunnerNavigationState,
  isSingleCaseReport,
  resolveRunnerNavigation,
} from './navigation';
import { buildOverviewProjects, createOverviewState } from './overview-model';
import { ReportThemeContext } from './report-header';
import { RunOverview } from './run-overview';
import { getSelectTheme } from './select';
import type { RunnerCaseDisplayMode } from './view-primitives';

const reportTheme = globalThemeConfig();

interface TestRunnerReportProps {
  dump: TestRunReportDump;
  reports: PlaywrightTasks[];
  renderAgentReport(reports: PlaywrightTasks[]): ReactNode;
}

export default function TestRunnerReport({
  dump,
  reports,
  renderAgentReport,
}: TestRunnerReportProps): JSX.Element {
  const { darkModeEnabled: isDarkMode, setDarkModeEnabled } =
    useGlobalPreference();
  const issues = useMemo(() => collectReportIssues(dump), [dump]);
  const cases = useMemo(() => flattenRunnerCases(dump), [dump]);
  const health = useMemo(() => getRunnerHealth(cases), [cases]);
  const projects = useMemo(
    () => buildOverviewProjects(dump, cases, issues),
    [cases, dump, issues],
  );
  const stepIndex = useMemo(
    () => buildRunnerStepIndex(dump, cases),
    [cases, dump],
  );
  const visualIndex = useMemo(() => buildRunnerVisualIndex(reports), [reports]);
  const [caseDisplayMode, setCaseDisplayMode] = useState<RunnerCaseDisplayMode>(
    () => (cases.length > 0 && cases.length <= 6 ? 'detailed' : 'compact'),
  );
  const [overviewState, setOverviewState] = useState(() =>
    createOverviewState(projects),
  );
  const [navigation, setNavigation] = useState<RunnerNavigationState>(() =>
    resolveRunnerNavigation(window.location.hash, cases, projects, stepIndex),
  );
  const mainRef = useRef<HTMLElement>(null);
  const overviewReturnStateRef = useRef<{
    scrollTop: number;
    caseKey?: string;
  }>({ scrollTop: 0 });
  const { page, selectedCaseKey, deepLinkedStepId, navigationIssue } =
    navigation;
  const selectedCase = cases.find((item) => item.key === selectedCaseKey);

  useEffect(() => {
    document.documentElement.setAttribute(
      'data-theme',
      isDarkMode ? 'dark' : 'light',
    );
  }, [isDarkMode]);

  useEffect(() => {
    const syncNavigationFromUrl = () => {
      setNavigation(
        resolveRunnerNavigation(
          window.location.hash,
          cases,
          projects,
          stepIndex,
        ),
      );
      window.requestAnimationFrame(() => {
        if (mainRef.current) mainRef.current.scrollTop = 0;
      });
    };
    window.addEventListener('popstate', syncNavigationFromUrl);
    window.addEventListener('hashchange', syncNavigationFromUrl);
    return () => {
      window.removeEventListener('popstate', syncNavigationFromUrl);
      window.removeEventListener('hashchange', syncNavigationFromUrl);
    };
  }, [cases, projects, stepIndex]);

  const restoreView = ({
    scrollTop = 0,
    focusCaseKey,
  }: {
    scrollTop?: number;
    focusCaseKey?: string;
  } = {}) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const main = mainRef.current;
        if (!main) return;
        main.scrollTop = scrollTop;
        const caseRow = focusCaseKey
          ? Array.from(
              main.querySelectorAll<HTMLElement>('[data-case-key]'),
            ).find((row) => row.dataset.caseKey === focusCaseKey)
          : undefined;
        const focusTarget = caseRow?.querySelector('.runner-case-open') as
          | HTMLElement
          | null
          | undefined;
        (focusTarget ?? main).focus({ preventScroll: true });
      });
    });
  };
  const navigate = (
    route: RunnerRoute,
    viewState: { scrollTop?: number; focusCaseKey?: string } = {},
  ) => {
    const nextHash = runnerHashForRoute(route, window.location.hash);
    if (nextHash !== (window.location.hash || '#')) {
      window.history.pushState({ midsceneRunnerRoute: true }, '', nextHash);
    }
    setNavigation(
      resolveRunnerNavigation(nextHash, cases, projects, stepIndex),
    );
    restoreView(viewState);
  };
  const openCase = (item: RunnerCaseView, stepId?: string) => {
    if (page === 'overview')
      overviewReturnStateRef.current = {
        scrollTop: mainRef.current?.scrollTop ?? 0,
        caseKey: item.key,
      };
    navigate({
      page: 'case',
      caseKey: item.key,
      projectId: item.project.projectId,
      stepId,
    });
  };
  const backFromCase = () => {
    navigate(
      { page: 'overview' },
      {
        scrollTop: overviewReturnStateRef.current.scrollTop,
        focusCaseKey: overviewReturnStateRef.current.caseKey,
      },
    );
  };
  return (
    <ConfigProvider
      theme={{
        ...reportTheme,
        algorithm: isDarkMode ? theme.darkAlgorithm : theme.defaultAlgorithm,
        components: {
          ...reportTheme.components,
          Select: {
            ...reportTheme.components?.Select,
            ...getSelectTheme(isDarkMode),
          },
        },
      }}
    >
      <AntdApp component={false}>
        <ReportThemeContext.Provider
          value={{ darkModeEnabled: isDarkMode, setDarkModeEnabled }}
        >
          <div
            className="test-runner-report"
            data-theme={isDarkMode ? 'dark' : 'light'}
            data-page={page}
          >
            <main
              ref={mainRef}
              className="runner-main"
              tabIndex={-1}
              aria-label="Test report content"
            >
              {navigationIssue ? (
                <ErrorCards
                  label="Navigation issue"
                  issues={[navigationIssue]}
                />
              ) : null}
              {page === 'case' && selectedCase ? (
                <CaseWorkspace
                  key={selectedCase.key}
                  backLabel="Overview"
                  item={selectedCase}
                  issues={issues}
                  standaloneRun={
                    isSingleCaseReport(projects) ? dump : undefined
                  }
                  visualIndex={visualIndex}
                  reports={reports}
                  initialStepId={deepLinkedStepId}
                  renderAgentReport={renderAgentReport}
                  onBack={backFromCase}
                  onNavigateCase={(direction) => {
                    const next = cases[cases.indexOf(selectedCase) + direction];
                    if (next) openCase(next);
                  }}
                  caseNavigation={
                    <CaseNavigation
                      projects={projects}
                      currentCaseKey={selectedCase.key}
                      onOpenCase={openCase}
                    />
                  }
                />
              ) : (
                <RunOverview
                  visualIndex={visualIndex}
                  dump={dump}
                  issues={issues}
                  cases={cases}
                  health={health}
                  projects={projects}
                  caseDisplayMode={caseDisplayMode}
                  onCaseDisplayModeChange={setCaseDisplayMode}
                  state={overviewState}
                  onStateChange={setOverviewState}
                  onOpenCase={openCase}
                />
              )}
            </main>
          </div>
        </ReportThemeContext.Provider>
      </AntdApp>
    </ConfigProvider>
  );
}
