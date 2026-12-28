import { useLang } from '@rspress/core/runtime';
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
import {
  type ModelLogoSeries,
  getGroundingAccuracyHighlight,
  getGroundingSeriesLogo,
  isMonochromeLogo,
} from './grounding-series-data';
import {
  type ModelManifestId,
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
  otherRecommended?: ReactNode;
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

/** Renders the structured slots (example, other recommended, legacy) plus free-form notes. */
function ModelConfigBody({
  item,
  body,
  isZh,
}: {
  item: ModelConfigItemProps;
  body: ReactNode[];
  isZh: boolean;
}) {
  const hasExtraNotes = body.length > 0;
  return (
    <>
      {item.example ? (
        <>
          <p className="model-config-example-label">
            {isZh ? '配置示例' : 'Configuration example'}
          </p>
          {item.example}
        </>
      ) : null}
      {item.otherRecommended ? (
        <p className="model-siblings-note">
          <span>{isZh ? '其他推荐模型：' : 'Other recommended:'}</span>
          <span>{item.otherRecommended}</span>
        </p>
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
      {hasExtraNotes ? <div className="model-extra-notes">{body}</div> : null}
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

export function ModelConfigBrowser({
  activeModel,
  children,
}: {
  activeModel?: string;
  children: ReactNode;
}) {
  const lang = useLang();
  const isZh = lang === 'zh';
  const comparisonHref = isZh ? '/zh/model-comparison' : '/model-comparison';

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

  // When landing on a dedicated model route (/model-api-setup/<id>), sync selection
  // and scroll straight to the Supported Models section (like a #hash anchor).
  useEffect(() => {
    if (!activeModel) return;
    setSelectedId(activeModel);
    if (typeof window === 'undefined' || window.location.hash) return;
    const frameId = window.requestAnimationFrame(() => {
      scrollToModelsSection();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [activeModel, scrollToModelsSection]);

  // Redirect legacy #hash links (e.g. /model-api-setup#deepseek) in place to the real model route.
  useEffect(() => {
    const syncFromHash = () => {
      if (typeof window === 'undefined') return;
      const hash = decodeURIComponent(window.location.hash.replace(/^#/, ''));
      if (!hash) return;
      const matched = items.find((item) => matchesItem(item.props, hash));
      if (!matched) return;
      setSelectedId(matched.props.id);
      const target = modelApiSetupRoute(
        lang,
        matched.props.id as ModelManifestId,
      );
      if (window.location.pathname !== target || window.location.hash) {
        window.history.replaceState(window.history.state, '', target);
      }
      window.requestAnimationFrame(() => {
        scrollToModelsSection();
      });
    };

    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, [items, lang, scrollToModelsSection]);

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
    <div ref={containerRef} className="model-config-browser">
      <nav
        className="model-config-grid"
        aria-label={isZh ? '支持的模型列表' : 'Supported models'}
      >
        {items.map(({ props: item }) => {
          const isActive = item.id === activeItem?.id;
          const logo = item.family
            ? getGroundingSeriesLogo(item.family)
            : undefined;
          const href = modelApiSetupRoute(lang, item.id as ModelManifestId);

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
                if (
                  typeof window !== 'undefined' &&
                  (window.location.pathname !== href || window.location.hash)
                ) {
                  window.history.replaceState(window.history.state, '', href);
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
              <span className="model-grid-card-name">{item.title}</span>
              {item.badge ? (
                <span className="model-grid-card-tag">{item.badge}</span>
              ) : null}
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
              item={activeItem}
              body={activeEntry.body}
              isZh={isZh}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
