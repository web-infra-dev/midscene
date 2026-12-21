import { sortBy } from 'es-toolkit';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  HashRouter,
  Link,
  MemoryRouter,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router';
import type { UIData } from '../core/reporter';
import { Performance } from './Performance';
import { brandLogo } from './brand';
import { DetailsPanel } from './components/DetailsPanel';
import { Filters as FilterBar } from './components/Filters';
import { useHelpPopoverPosition } from './components/MetricHelp';
import { ResultPanel, ResultStatus } from './components/ResultPanel';
import { ScreenshotPanel } from './components/ScreenshotPanel';
import {
  type EvaluationResult,
  type Filters,
  emptyFilters,
  filterTestcases,
  testcasePath,
} from './types';

export function App({ data }: { data: UIData }) {
  useHelpPopoverPosition();
  const [detailsPath, setDetailsPath] = useState<string>();
  useEffect(() => {
    if (detailsPath === undefined) return;
    const close = () => setDetailsPath(undefined);
    window.addEventListener('hashchange', close);
    return () => window.removeEventListener('hashchange', close);
  }, [detailsPath]);

  return (
    <>
      <HashRouter>
        <BenchmarkPage data={data} onShowTestcase={setDetailsPath} />
      </HashRouter>
      {detailsPath !== undefined && (
        <dialog
          className="testcase-details-dialog"
          aria-labelledby="testcase-details-title"
          ref={(element) => {
            if (element && !element.open) element.showModal();
          }}
          onClose={() => setDetailsPath(undefined)}
        >
          <header className="testcase-details-heading">
            <h2 id="testcase-details-title">Testcase Details</h2>
            <form method="dialog">
              <button className="button" type="submit">
                Close
              </button>
            </form>
          </header>
          <MemoryRouter initialEntries={[detailsPath]}>
            <BenchmarkPage data={data} />
          </MemoryRouter>
        </dialog>
      )}
    </>
  );
}

function BenchmarkPage({
  data,
  onShowTestcase,
}: {
  data: UIData;
  onShowTestcase?: (path: string) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const isReport = data.mode === 'report';
  const [search, setSearch] = useState('');
  const filters = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return {
      search,
      platform: params.get('platform') ?? '',
      category: params.get('category') ?? '',
      dataset: params.get('dataset') ?? '',
      outcome: params.get('outcome') ?? '',
      result: isReport ? (params.get('result') ?? '') : '',
    };
  }, [location.search, search, isReport]);
  const [zoom, setZoom] = useState<'fit' | 'actual'>('fit');
  const [showGT, setShowGT] = useState(true);
  const [showPrediction, setShowPrediction] = useState(true);
  const caseNavigation = useRef<HTMLElement>(null);
  const isOverview = isReport && location.pathname === '/overview';
  const datasetLicenses = isReport ? data.datasetLicenses : undefined;
  const isLicenses =
    Boolean(datasetLicenses?.length) && location.pathname === '/licenses';
  const title =
    isReport && data.evaluationId
      ? `Midscene Grounding Benchmark - Evaluation ${data.evaluationId}`
      : 'Midscene Grounding Benchmark';
  const parts = location.pathname.split('/').filter(Boolean);
  const isTestcases = parts[0] === 'testcases';
  const requestedCase = (() => {
    try {
      return parts[1] ? decodeURIComponent(parts[1]) : undefined;
    } catch {
      return undefined;
    }
  })();
  const testcases = useMemo(
    () => sortBy(data.testcases, ['name']),
    [data.testcases],
  );
  const models = useMemo(
    () => [...(data.models ?? [])].sort().reverse(),
    [data.models],
  );
  const requestedModel = new URLSearchParams(location.search).get('model');
  const selectedModel =
    requestedModel && models.includes(requestedModel)
      ? requestedModel
      : models[0];
  const resultsByModel = useMemo(() => {
    const index = new Map(
      models.map((model) => [model, new Map<string, EvaluationResult>()]),
    );
    for (const result of data.results ?? []) {
      const { displayName, testcase } = result.input;
      index.get(displayName)?.set(testcase, result);
    }
    return index;
  }, [data.results, models]);
  const modelResults = resultsByModel.get(selectedModel);
  const filtered = useMemo(
    () => filterTestcases(testcases, filters, modelResults),
    [testcases, filters, modelResults],
  );
  const unknownCase =
    requestedCase !== undefined &&
    !testcases.some((testcase) => testcase.name === requestedCase);
  const selectedIndex =
    !unknownCase && filtered.length
      ? Math.max(
          0,
          filtered.findIndex((testcase) => testcase.name === requestedCase),
        )
      : -1;
  const selected = filtered[selectedIndex];
  const selectedName = selected?.name;
  const selectedResult = selected && modelResults?.get(selected.name);
  const previous = filtered[selectedIndex - 1];
  const next = selectedIndex >= 0 ? filtered[selectedIndex + 1] : undefined;

  useEffect(() => {
    if (
      isTestcases &&
      filters.result &&
      !unknownCase &&
      selectedName !== requestedCase
    )
      navigate(testcasePath(selectedName, selectedModel, location.search), {
        replace: true,
      });
  }, [
    isTestcases,
    filters.result,
    unknownCase,
    selectedName,
    requestedCase,
    selectedModel,
    location.search,
    navigate,
  ]);
  useEffect(() => {
    if (!onShowTestcase) return;
    document.title = isLicenses
      ? `Licenses · ${title}`
      : isOverview
        ? title
        : `${selected?.name ?? 'Testcases'} · ${isReport ? 'Report' : 'Viewer'} · ${title}`;
  }, [isLicenses, isOverview, selected, isReport, title, onShowTestcase]);
  useEffect(() => {
    caseNavigation.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest' });
    document
      .querySelector('.case-model-option[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedName, selectedModel, isTestcases]);
  useEffect(() => {
    if (!isTestcases) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target;
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (target instanceof Element &&
          target.closest(
            'input, textarea, select, [contenteditable], [role="combobox"], [role="listbox"], [role="option"]',
          )) ||
        (target instanceof Element &&
          target.closest('#image-viewport[data-zoom="actual"]'))
      )
        return;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const testcase = event.key === 'ArrowUp' ? previous : next;
        if (testcase)
          navigate(testcasePath(testcase.name, selectedModel, location.search));
      } else if (
        isReport &&
        selectedModel &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        event.preventDefault();
        const model =
          models[
            models.indexOf(selectedModel) + (event.key === 'ArrowLeft' ? -1 : 1)
          ];
        if (model) navigate(testcasePath(selectedName, model, location.search));
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [
    isTestcases,
    isReport,
    selectedName,
    previous,
    next,
    selectedModel,
    models,
    location.search,
    navigate,
  ]);

  function updateFilters(values: Filters) {
    setSearch(values.search);
    const params = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(values)) {
      if (key === 'search') continue;
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const matches = filterTestcases(testcases, values, modelResults);
    navigate(
      testcasePath(
        matches.some((testcase) => testcase.name === selectedName)
          ? selectedName
          : matches[0]?.name,
        selectedModel,
        params.toString(),
      ),
      { replace: true },
    );
  }

  if (!isTestcases && !isOverview && !isLicenses)
    return (
      <Navigate
        to={`${isReport ? '/overview' : '/testcases'}${location.search}`}
        replace
      />
    );

  return (
    <>
      <header className="app-header">
        {onShowTestcase && (
          <div className="app-toolbar">
            <div className="brand">
              <img
                className="brand-logo"
                src={brandLogo}
                alt=""
                width="33"
                height="33"
              />
              <h1>{title}</h1>
            </div>
          </div>
        )}
        {isReport && onShowTestcase && (
          <nav className="page-navigation" aria-label="Main navigation">
            <Link
              to={{ pathname: '/overview', search: location.search }}
              aria-current={isOverview ? 'page' : undefined}
            >
              Overview
            </Link>
            <Link
              to={testcasePath(selected?.name, selectedModel, location.search)}
              aria-current={isTestcases ? 'page' : undefined}
            >
              Testcases
            </Link>
            {!!datasetLicenses?.length && (
              <Link
                to={{ pathname: '/licenses', search: location.search }}
                aria-current={isLicenses ? 'page' : undefined}
              >
                Licenses
              </Link>
            )}
          </nav>
        )}
        {isTestcases && (
          <FilterBar
            testcases={testcases}
            filters={filters}
            showResults={isReport}
            onChange={updateFilters}
            onClear={() => updateFilters(emptyFilters)}
          />
        )}
      </header>
      {isReport && !isLicenses && (data.summaries?.missing ?? 0) > 0 && (
        <output className="app-error incomplete-run">
          <strong>
            {data.results?.length
              ? 'Incomplete evaluation'
              : 'No results available.'}
          </strong>
          {data.results?.length ? (
            <span>
              {data.summaries?.missing} missing results. Missing results are
              excluded from accuracy calculations.
            </span>
          ) : null}
        </output>
      )}
      {data.mode === 'report' && isOverview && onShowTestcase ? (
        <main className="overview-page">
          <Performance
            overview={data.overview}
            firstTestcase={testcases[0]?.name}
            onOpenTestcase={() => setSearch('')}
            onShowTestcase={onShowTestcase}
          />
        </main>
      ) : isLicenses ? (
        <main className="overview-page">
          <section
            className="dataset-licenses"
            aria-labelledby="dataset-licenses-heading"
          >
            <h2 id="dataset-licenses-heading">Licenses &amp; Attribution</h2>
            {datasetLicenses?.map((license) => (
              <pre key={license}>{license}</pre>
            ))}
          </section>
        </main>
      ) : (
        <div className="app-shell">
          <aside className="sidebar" aria-label="Testcases">
            <nav
              ref={caseNavigation}
              className="case-navigation"
              aria-label="Testcases"
            >
              <ol id="case-list" className="case-list">
                {filtered.map((testcase) => {
                  const result = modelResults?.get(testcase.name);
                  return (
                    <li key={testcase.name}>
                      <Link
                        className="case-button"
                        to={testcasePath(
                          testcase.name,
                          selectedModel,
                          location.search,
                        )}
                        aria-current={
                          testcase.name === selectedName ? 'true' : 'false'
                        }
                      >
                        <span className="case-button-name">
                          {testcase.name}
                        </span>
                        <span className="case-button-meta">
                          <span>
                            <span
                              className={`platform-dot ${testcase.platform}`}
                              aria-hidden="true"
                            />
                            {testcase.platform === 'web' ? 'Web' : 'Mobile'}
                          </span>
                          <span>{testcase.category.item}</span>
                          {isReport ? (
                            <ResultStatus result={result} />
                          ) : (
                            testcase.groundTruth === 'REFUSAL' && (
                              <span>Refusal</span>
                            )
                          )}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
              {!filtered.length && (
                <p className="list-empty">No matching testcases</p>
              )}
            </nav>
            <div className="sidebar-footer">
              <span>↑ / ↓ Testcases{isReport && ' · ← / → Models'}</span>
              <output
                id="result-count"
                className="result-count"
                aria-live="polite"
              >
                {filtered.length} / {testcases.length} testcases
              </output>
            </div>
          </aside>
          <main id="main" className="main">
            <div
              id={selected ? 'case-detail' : undefined}
              className="case-detail"
            >
              {selected && (
                <header className="case-heading">
                  <div className="case-heading-text">
                    <div className="case-eyebrow">
                      <span>
                        {selected.platform === 'web' ? 'Web' : 'Mobile'}
                      </span>
                      <span className="eyebrow-dot">/</span>
                      <span>{selected.category.item}</span>
                      {isReport && selectedModel && (
                        <>
                          <span className="eyebrow-dot">/</span>
                          <span>{selectedModel}</span>
                        </>
                      )}
                    </div>
                    <h2 id="case-name">{selected.name}</h2>
                  </div>
                  <div
                    className="case-pagination"
                    aria-label="Testcase navigation"
                  >
                    <span id="case-position" className="case-position">
                      {selectedIndex + 1} / {filtered.length}
                    </span>
                    <button
                      id="previous-case"
                      className="icon-button"
                      type="button"
                      aria-label="Previous"
                      aria-keyshortcuts="ArrowUp"
                      title="Previous testcase (↑)"
                      disabled={!previous}
                      onClick={() =>
                        previous &&
                        navigate(
                          testcasePath(
                            previous.name,
                            selectedModel,
                            location.search,
                          ),
                        )
                      }
                    >
                      ↑
                    </button>
                    <button
                      id="next-case"
                      className="icon-button"
                      type="button"
                      aria-label="Next"
                      aria-keyshortcuts="ArrowDown"
                      title="Next testcase (↓)"
                      disabled={!next}
                      onClick={() =>
                        next &&
                        navigate(
                          testcasePath(
                            next.name,
                            selectedModel,
                            location.search,
                          ),
                        )
                      }
                    >
                      ↓
                    </button>
                  </div>
                </header>
              )}
              {isReport && (
                <section
                  className="case-model-switcher"
                  aria-label="Model results"
                >
                  <span className="case-model-label">Model</span>
                  <div className="case-model-options">
                    {models.map((model) => (
                      <Link
                        key={model}
                        to={testcasePath(selectedName, model, location.search)}
                        className="case-model-option"
                        aria-current={
                          selectedModel === model ? 'true' : 'false'
                        }
                      >
                        <span>{model}</span>
                        {selected && (
                          <ResultStatus
                            result={resultsByModel
                              .get(model)
                              ?.get(selected.name)}
                          />
                        )}
                      </Link>
                    ))}
                  </div>
                </section>
              )}
              {selected ? (
                <div className="case-workspace">
                  <ScreenshotPanel
                    key={selected.name}
                    testcase={selected}
                    zoom={zoom}
                    onZoomChange={setZoom}
                    showGT={showGT}
                    onShowGTChange={setShowGT}
                    result={selectedResult}
                    showPrediction={showPrediction}
                    onShowPredictionChange={setShowPrediction}
                  />
                  <DetailsPanel testcase={selected}>
                    {isReport && (
                      <ResultPanel
                        model={selectedModel}
                        result={selectedResult}
                      />
                    )}
                  </DetailsPanel>
                </div>
              ) : (
                <section className="empty-state">
                  <div className="empty-symbol" aria-hidden="true">
                    ⌕
                  </div>
                  <h2>
                    {unknownCase
                      ? 'Testcase not found'
                      : 'No matching testcases'}
                  </h2>
                  <p>
                    {unknownCase
                      ? 'Select a testcase from the list.'
                      : 'Try changing or clearing the filters.'}
                  </p>
                  {Object.values(filters).some(Boolean) && (
                    <button
                      className="button"
                      type="button"
                      onClick={() => updateFilters(emptyFilters)}
                    >
                      Clear filters
                    </button>
                  )}
                </section>
              )}
            </div>
          </main>
        </div>
      )}
    </>
  );
}
