import { useLang, useNavigate } from '@rspress/core/runtime';
import { Callout, getCustomMDXComponent } from '@rspress/core/theme';
import {
  Children,
  type ReactElement,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ModelConfigCard } from './ModelConfigCard';
import {
  type GroundingModelBenchmark,
  type ModelLogoSeries,
  getGroundingAccuracyHighlight,
  getGroundingSeriesLogo,
  getGroundingSeriesModels,
  isMonochromeLogo,
  isRecommendedBenchmarkModel,
} from './grounding-series-data';
import {
  type ExtraCatalogModel,
  getFeaturedProvidersForSeries,
  getModelFamily,
  getSeriesExtraModels,
  getSeriesProvidersForModel,
  isCatalogModelRecommended,
} from './model-catalog';
import { type ModelProvider, PUBLIC_SITE_ORIGIN } from './model-config-code';
import {
  type ModelManifestId,
  getModelCardConfig,
  modelApiSetupRoute,
  modelManifest,
} from './model-manifest';
import './ModelConfigBrowser.css';

export interface ModelConfigItemProps {
  id: string;
  title: string;
  description?: string;
  family?: ModelLogoSeries;
  aliases?: string[];
  badge?: string;
  example?: ReactNode;
  legacy?: ReactNode[];
  children?: ReactNode;
}

function getItemDescription(item: ModelConfigItemProps): string | undefined {
  if (item.description) return item.description;
  if (item.id in modelManifest) {
    return modelManifest[item.id as ModelManifestId].recommendedLabel;
  }
  return undefined;
}

/** Declarative container rendered by ModelConfigBrowser. */
export function ModelConfigItem({ children }: ModelConfigItemProps) {
  return <>{children}</>;
}

const DEFAULT_VISIBLE_BENCHMARK_ROWS = 3;

function formatEconomy(value: number, isZh: boolean): string {
  const formatted = Math.round(value).toLocaleString('en-US');
  return isZh ? `${formatted} 次 / $1` : `${formatted} / $1`;
}

// Preserves scroll position across client-side route transitions triggered by
// clicking a model card in place, while direct/external landings still scroll
// to the Supported Models section.
let pendingInPageScrollY: number | null = null;

function ModelBenchmarkSection({
  models,
  extraModels,
  recommendedLabel,
  selectedModel,
  onSelectModel,
  comparisonHref,
  embed,
  isZh,
}: {
  models: GroundingModelBenchmark[];
  extraModels: ExtraCatalogModel[];
  recommendedLabel?: string;
  selectedModel?: string;
  onSelectModel?: (modelName: string) => void;
  comparisonHref: string;
  embed?: boolean;
  isZh: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  const mergedRows = useMemo(() => {
    const rows: Array<{
      model: string;
      recommended: boolean;
      accuracy?: number;
      performance?: number;
      economy?: number;
    }> = [
      ...models.map((row) => ({
        model: row.model,
        recommended: isCatalogModelRecommended(row.model, recommendedLabel),
        accuracy: row.accuracy,
        performance: row.performance,
        economy: row.economy,
      })),
      ...extraModels.map((extra) => ({
        model: extra.model,
        recommended: isCatalogModelRecommended(extra.model, recommendedLabel),
        accuracy: extra.benchmark?.accuracy,
        performance: extra.benchmark?.performance,
        economy: extra.benchmark?.economy,
      })),
    ];

    rows.sort((a, b) => {
      if (a.recommended !== b.recommended) {
        return a.recommended ? -1 : 1;
      }
      const accA = a.accuracy ?? Number.NEGATIVE_INFINITY;
      const accB = b.accuracy ?? Number.NEGATIVE_INFINITY;
      if (accA !== accB) {
        return accB - accA;
      }
      const perfA = a.performance ?? Number.POSITIVE_INFINITY;
      const perfB = b.performance ?? Number.POSITIVE_INFINITY;
      if (perfA !== perfB) {
        return perfA - perfB;
      }
      return 0;
    });

    return rows;
  }, [models, extraModels, recommendedLabel]);

  const totalCount = mergedRows.length;
  if (totalCount === 0) return null;

  if (import.meta.env.SSG_MD) {
    return (
      <table>
        <thead>
          <tr>
            <th>{isZh ? '模型' : 'Model'}</th>
            <th>{isZh ? '定位准确率' : 'Accuracy'}</th>
            <th>{isZh ? '平均估算耗时' : 'Est. avg. latency'}</th>
            <th>{isZh ? '性价比（每 $1）' : 'Economy (per $1)'}</th>
          </tr>
        </thead>
        <tbody>
          {mergedRows.map((row) => (
            <tr key={row.model}>
              <td>
                {row.model}
                {row.recommended ? (isZh ? '（推荐）' : ' (Recommended)') : ''}
              </td>
              <td>
                {row.accuracy !== undefined
                  ? `${row.accuracy.toFixed(1)}%`
                  : '—'}
              </td>
              <td>
                {row.performance !== undefined
                  ? `${row.performance.toFixed(2)}s`
                  : '—'}
              </td>
              <td>
                {row.economy !== undefined
                  ? formatEconomy(row.economy, isZh)
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  const canExpand = totalCount > DEFAULT_VISIBLE_BENCHMARK_ROWS;
  const visibleRows =
    canExpand && !expanded
      ? mergedRows.slice(0, DEFAULT_VISIBLE_BENCHMARK_ROWS)
      : mergedRows;

  return (
    <div className="model-benchmark-section is-top">
      <div className="model-benchmark-header">
        <div className="model-benchmark-heading">
          <span className="model-benchmark-title">
            {isZh ? '定位基准测评' : 'Grounding benchmark'}
          </span>
          {totalCount > 1 ? (
            <span className="model-benchmark-count">
              {isZh ? `共 ${totalCount} 款` : `${totalCount} models`}
            </span>
          ) : null}
        </div>
        <a
          className="model-benchmark-more"
          href={comparisonHref}
          target={embed ? '_blank' : undefined}
          rel={embed ? 'noreferrer' : undefined}
        >
          {isZh ? '完整模型对比 ↗' : 'Full comparison ↗'}
        </a>
      </div>

      <div className="model-benchmark-table-wrap">
        <table className="model-benchmark-table">
          <thead>
            <tr>
              <th>{isZh ? '模型' : 'Model'}</th>
              <th>{isZh ? '定位准确率' : 'Accuracy'}</th>
              <th
                title={
                  isZh
                    ? '基于 token 用量、延迟与吞吐估算的理论定位耗时（越低越快）'
                    : 'Estimated average grounding latency calculated from token usage, model latency, and throughput (lower is faster)'
                }
              >
                {isZh ? '平均估算耗时' : 'Est. avg. latency'}
              </th>
              <th
                title={
                  isZh
                    ? '平均每 1 美元可运行的定位题数（越高越省）'
                    : 'Average grounding tasks per $1 (higher is cheaper)'
                }
              >
                {isZh ? '性价比' : 'Economy'}
              </th>
              <th className="model-benchmark-action-col">
                {isZh ? '操作' : 'Action'}
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => {
              const isSelected = row.model === selectedModel;
              return (
                <tr
                  key={row.model}
                  className={isSelected ? 'is-recommended' : undefined}
                >
                  <td className="model-benchmark-name-cell">
                    <span className="model-benchmark-name-inner">
                      <span className="model-benchmark-model-name">
                        {row.model}
                      </span>
                      {row.recommended ? (
                        <span className="model-benchmark-rec-badge">
                          {isZh ? '推荐' : 'Recommended'}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td
                    className={
                      row.accuracy !== undefined
                        ? 'model-benchmark-acc-cell'
                        : 'model-benchmark-num-cell'
                    }
                  >
                    {row.accuracy !== undefined ? (
                      `${row.accuracy.toFixed(1)}%`
                    ) : (
                      <span className="model-benchmark-empty">—</span>
                    )}
                  </td>
                  <td className="model-benchmark-num-cell">
                    {row.performance !== undefined ? (
                      `${row.performance.toFixed(2)}s`
                    ) : (
                      <span className="model-benchmark-empty">—</span>
                    )}
                  </td>
                  <td className="model-benchmark-num-cell">
                    {row.economy !== undefined ? (
                      formatEconomy(row.economy, isZh)
                    ) : (
                      <span className="model-benchmark-empty">—</span>
                    )}
                  </td>
                  <td className="model-benchmark-action-col">
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={`model-use-btn${isSelected ? ' is-selected' : ''}`}
                      onClick={() => onSelectModel?.(row.model)}
                    >
                      {isZh ? '使用' : 'Use'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {canExpand ? (
          <button
            type="button"
            className="model-benchmark-toggle"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? isZh
                ? '收起'
                : 'Show fewer'
              : isZh
                ? `展开全部 ${totalCount} 款模型`
                : `Show all ${totalCount} models`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Renders the benchmark table on top, linked to the config card below, followed by legacy and extra notes. */
function ModelConfigBody({
  item,
  body,
  isZh,
  comparisonHref,
  embed,
}: {
  item: ModelConfigItemProps;
  body: ReactNode[];
  isZh: boolean;
  comparisonHref: string;
  embed?: boolean;
}) {
  const lang = isZh ? 'zh' : 'en';
  const hasExtraNotes = body.length > 0;
  const extraNotesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!embed) return;
    const container = extraNotesRef.current;
    if (!container) return;
    for (const anchor of container.querySelectorAll<HTMLAnchorElement>('a')) {
      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#')) continue;
      if (rawHref.startsWith('/')) {
        anchor.setAttribute('href', `${PUBLIC_SITE_ORIGIN}${rawHref}`);
      }
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noreferrer');
    }
  }, [embed, item.id]);
  const benchmarkModels = getGroundingSeriesModels(item.family);
  const extraModels = useMemo(
    () => getSeriesExtraModels(item.family),
    [item.family],
  );
  const recommendedLabel = getItemDescription(item);

  const defaultSelectedModel = useMemo(() => {
    const matched = benchmarkModels.find((row) =>
      isRecommendedBenchmarkModel(row.model, recommendedLabel),
    );
    return matched?.model ?? benchmarkModels[0]?.model ?? extraModels[0]?.model;
  }, [benchmarkModels, extraModels, recommendedLabel]);

  const [selectedModel, setSelectedModel] = useState<string | undefined>(
    defaultSelectedModel,
  );

  const manifestEntry =
    item.id in modelManifest
      ? modelManifest[item.id as ModelManifestId]
      : undefined;

  const dynamicCardNode = useMemo(() => {
    if (!manifestEntry || !selectedModel || import.meta.env.SSG_MD) {
      return null;
    }
    const baseConfig = getModelCardConfig(item.id as ModelManifestId, lang);
    const defaultFamily =
      typeof baseConfig.modelFamily === 'string'
        ? baseConfig.modelFamily
        : baseConfig.modelFamily.value;
    const resolvedFamily = getModelFamily(selectedModel, defaultFamily);
    const providers = getSeriesProvidersForModel(
      item.family,
      selectedModel,
      lang,
    );
    if (providers.length === 0) return null;

    return (
      <ModelConfigCard
        {...baseConfig}
        embed={embed}
        modelFamily={resolvedFamily}
        providers={providers as [ModelProvider, ...ModelProvider[]]}
      />
    );
  }, [embed, item.id, item.family, lang, manifestEntry, selectedModel]);

  return (
    <>
      <ModelBenchmarkSection
        key={item.id}
        models={benchmarkModels}
        extraModels={extraModels}
        recommendedLabel={recommendedLabel}
        selectedModel={selectedModel}
        onSelectModel={setSelectedModel}
        comparisonHref={comparisonHref}
        embed={embed}
        isZh={isZh}
      />

      {dynamicCardNode ? (
        <>
          <p className="model-config-example-label">
            {isZh ? '配置示例' : 'Configuration example'}
            {selectedModel ? ` · ${selectedModel}` : ''}
          </p>
          {dynamicCardNode}
        </>
      ) : item.example ? (
        <>
          <p className="model-config-example-label">
            {isZh ? '配置示例' : 'Configuration example'}
          </p>
          {item.example}
        </>
      ) : null}

      {item.legacy && item.legacy.length > 0 ? (
        <details className="model-legacy-details">
          <summary>
            {isZh ? 'Family 与旧版本说明' : 'Family and older versions'}
          </summary>
          <ul>
            {item.legacy.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {hasExtraNotes ? (
        <div ref={extraNotesRef} className="model-extra-notes">
          {body}
        </div>
      ) : null}
    </>
  );
}

interface ParsedModelItem {
  props: ModelConfigItemProps;
  body: ReactNode[];
}

function matchesItem(item: ModelConfigItemProps, hash: string): boolean {
  if (!hash) return false;
  if (item.id === hash) return true;
  return Boolean(item.aliases?.includes(hash));
}

function isPlainLeftClick(event: ReactMouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  );
}

/** Provides Rspress MDX components (code blocks, callouts, etc.) on `pageType: blank` embed pages. */
export function getEmbedMdxComponents() {
  return {
    ...getCustomMDXComponent(),
    $$$callout$$$: Callout,
  };
}

export function ModelConfigBrowser({
  activeModel,
  embed = false,
  children,
}: {
  activeModel?: string;
  embed?: boolean;
  children: ReactNode;
}) {
  const lang = useLang();
  const navigate = useNavigate();
  const isZh = lang === 'zh';
  const comparisonPath = isZh ? '/zh/model-comparison' : '/model-comparison';
  const comparisonHref = embed
    ? `${PUBLIC_SITE_ORIGIN}${comparisonPath}`
    : comparisonPath;

  const items = useMemo<ParsedModelItem[]>(() => {
    const result: ParsedModelItem[] = [];
    Children.forEach(children, (child) => {
      if (
        isValidElement(child) &&
        (child as ReactElement<ModelConfigItemProps>).props?.id
      ) {
        const props = (child as ReactElement<ModelConfigItemProps>).props;
        result.push({
          props,
          body: Children.toArray(props.children),
        });
      }
    });
    return result;
  }, [children]);

  const containerRef = useRef<HTMLDivElement>(null);

  const scrollToModelsSection = useCallback(() => {
    if (typeof window === 'undefined') return;
    const el = containerRef.current;
    if (!el) return;
    // Offset enough to show the "## 支持的模型" / "## Supported models" heading below the fixed nav bar.
    const top = Math.max(
      0,
      el.getBoundingClientRect().top + window.scrollY - 140,
    );
    window.scrollTo({ top, behavior: 'auto' });
  }, []);

  const [selectedId, setSelectedId] = useState<string>(
    () => activeModel ?? items[0]?.props.id ?? '',
  );

  // In normal mode, keep selection synced with the active route (`activeModel`).
  // Preserve scroll position for in-page card clicks; scroll to the Supported
  // Models section when landing directly on a dedicated model route.
  useEffect(() => {
    if (embed) return;
    setSelectedId(activeModel ?? items[0]?.props.id ?? '');
    if (typeof window === 'undefined') return;
    if (pendingInPageScrollY !== null) {
      const targetY = pendingInPageScrollY;
      pendingInPageScrollY = null;
      const frameId = window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
      return () => window.cancelAnimationFrame(frameId);
    }
    if (!activeModel || window.location.hash) return;
    const frameId = window.requestAnimationFrame(() => {
      scrollToModelsSection();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [activeModel, embed, items, scrollToModelsSection]);

  // Sync selection from #hash links (in normal mode, navigate via Rspress router
  // so useLocation/page data/language switcher stay in sync; in embed mode, keep
  // selection synced with #hash without mutating pathname).
  useEffect(() => {
    const syncFromHash = () => {
      if (typeof window === 'undefined') return;
      const hash = decodeURIComponent(window.location.hash.replace(/^#/, ''));
      if (!hash) return;
      const matched = items.find((item) => matchesItem(item.props, hash));
      if (!matched) return;
      setSelectedId(matched.props.id);
      if (embed) return;
      const target = modelApiSetupRoute(
        lang,
        matched.props.id as ModelManifestId,
      );
      if (window.location.pathname !== target || window.location.hash) {
        navigate(target, { replace: true });
      }
      window.requestAnimationFrame(() => {
        scrollToModelsSection();
      });
    };

    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, [embed, items, lang, navigate, scrollToModelsSection]);

  const activeEntry =
    items.find((item) => item.props.id === selectedId) ?? items[0];
  const activeItem = activeEntry?.props;

  // SSG-MD output for LLMs/Agents:
  // - On a dedicated model route (/model-api-setup/<id>), emit only that model's config.
  // - On the entry page (/model-api-setup), emit a compact directory linking to each model route.
  if (import.meta.env.SSG_MD) {
    if (activeModel && activeEntry && activeItem) {
      return (
        <section id={activeItem.id}>
          <ModelConfigBody
            item={activeItem}
            body={activeEntry.body}
            isZh={isZh}
            comparisonHref={comparisonHref}
          />
        </section>
      );
    }
    return (
      <ul>
        {items.map(({ props }) => {
          const href = modelApiSetupRoute(lang, props.id as ModelManifestId);
          const desc = getItemDescription(props);
          return (
            <li key={props.id}>
              <a href={href}>{props.title}</a>
              {desc ? ` — ${desc}` : null}
            </li>
          );
        })}
      </ul>
    );
  }

  const activeLogo = activeItem?.family
    ? getGroundingSeriesLogo(activeItem.family)
    : undefined;
  const activeHighlight = activeItem?.family
    ? getGroundingAccuracyHighlight(activeItem.family)
    : undefined;

  return (
    <div
      ref={containerRef}
      className={`model-config-browser${embed ? ' is-embed rp-doc' : ''}`}
    >
      <nav
        className="model-config-grid"
        aria-label={isZh ? '支持的模型列表' : 'Supported models'}
      >
        {items.map(({ props: item }) => {
          const isActive = item.id === activeItem?.id;
          const logo = item.family
            ? getGroundingSeriesLogo(item.family)
            : undefined;
          const featuredTags = getFeaturedProvidersForSeries(item.family, lang);
          const href = embed
            ? `#${item.id}`
            : modelApiSetupRoute(lang, item.id as ModelManifestId);

          return (
            <a
              key={item.id}
              href={href}
              aria-current={isActive ? 'page' : undefined}
              className={`model-grid-card${isActive ? ' is-active' : ''}`}
              title={getItemDescription(item)}
              onClick={(event) => {
                if (!isPlainLeftClick(event)) return;
                event.preventDefault();
                setSelectedId(item.id);
                if (typeof window === 'undefined') return;
                if (embed) {
                  if (window.location.hash !== href) {
                    window.history.replaceState(window.history.state, '', href);
                  }
                } else if (
                  window.location.pathname !== href ||
                  window.location.hash
                ) {
                  pendingInPageScrollY = window.scrollY;
                  navigate(href, { replace: true });
                }
              }}
            >
              {logo ? (
                <span className="model-grid-card-logo" aria-hidden="true">
                  <img
                    src={logo}
                    alt=""
                    className={`no-zoom${isMonochromeLogo(logo) ? ' is-monochrome' : ''}`}
                    width={18}
                    height={18}
                  />
                </span>
              ) : (
                <span
                  className="model-grid-card-logo is-fallback"
                  aria-hidden="true"
                >
                  {item.title.slice(0, 1)}
                </span>
              )}
              <span className="model-grid-card-content">
                <span className="model-grid-card-top">
                  <span className="model-grid-card-name">{item.title}</span>
                  {item.badge ? (
                    <span className="model-grid-card-tag">{item.badge}</span>
                  ) : null}
                </span>
                {featuredTags.length > 0 ? (
                  <span className="model-grid-card-meta">
                    {featuredTags.map((tag) => (
                      <span
                        key={tag.id}
                        className={`model-grid-card-provider is-tone-${tag.tone}`}
                      >
                        {tag.name}
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
            </a>
          );
        })}
      </nav>

      {activeEntry && activeItem ? (
        <div className="model-detail-panel">
          <div className="model-detail-header">
            <div className="model-detail-identity">
              {activeLogo ? (
                <span className="model-detail-logo" aria-hidden="true">
                  <img
                    src={activeLogo}
                    alt=""
                    className={`no-zoom${isMonochromeLogo(activeLogo) ? ' is-monochrome' : ''}`}
                    width={24}
                    height={24}
                  />
                </span>
              ) : null}
              <div>
                <div className="model-detail-title-row">
                  <div className="model-detail-title">{activeItem.title}</div>
                  {activeItem.badge ? (
                    <span className="model-detail-tag">{activeItem.badge}</span>
                  ) : null}
                </div>
                {getItemDescription(activeItem) ? (
                  <div className="model-detail-subtitle">
                    {isZh
                      ? `推荐模型：${getItemDescription(activeItem)}`
                      : `Recommended model: ${getItemDescription(activeItem)}`}
                  </div>
                ) : null}
              </div>
            </div>
            {activeHighlight ? (
              <a
                className="model-detail-benchmark-link"
                href={comparisonHref}
                target={embed ? '_blank' : undefined}
                rel={embed ? 'noreferrer' : undefined}
                title={
                  isZh
                    ? `Midscene grounding benchmark 最高准确率：${activeHighlight.model} (${activeHighlight.accuracy})`
                    : `Top Midscene grounding benchmark accuracy: ${activeHighlight.model} (${activeHighlight.accuracy})`
                }
              >
                {isZh
                  ? `最高定位准确率 ${activeHighlight.accuracy} ↗`
                  : `Top grounding accuracy ${activeHighlight.accuracy} ↗`}
              </a>
            ) : null}
          </div>

          <div className="model-detail-body">
            <ModelConfigBody
              key={activeItem.id}
              item={activeItem}
              body={activeEntry.body}
              isZh={isZh}
              comparisonHref={comparisonHref}
              embed={embed}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
