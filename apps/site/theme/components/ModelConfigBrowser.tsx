import { useLang } from '@rspress/core/runtime';
import {
  Children,
  type ReactElement,
  type ReactNode,
  isValidElement,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  type ModelLogoSeries,
  getGroundingAccuracyHighlight,
  getGroundingSeriesLogo,
} from './grounding-series-data';
import { type ModelManifestId, modelManifest } from './model-manifest';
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
  heading: ReactNode;
  body: ReactNode[];
}

function getHashTarget(): string {
  if (typeof window === 'undefined') return '';
  return decodeURIComponent(window.location.hash.replace(/^#/, ''));
}

function matchesItem(item: ModelConfigItemProps, hash: string): boolean {
  if (!hash) return false;
  if (item.id === hash) return true;
  return Boolean(item.aliases?.includes(hash));
}

function isHeadingElement(node: ReactNode): boolean {
  if (!isValidElement(node)) return false;
  if (typeof node.type === 'string') {
    return /^h[1-6]$/.test(node.type);
  }
  return Boolean(
    node.props &&
      typeof node.props === 'object' &&
      'id' in node.props &&
      typeof (node.props as { id?: unknown }).id === 'string',
  );
}

export function ModelConfigBrowser({ children }: { children: ReactNode }) {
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
        const childNodes = Children.toArray(props.children);
        if (childNodes.length > 0 && isHeadingElement(childNodes[0])) {
          result.push({
            props,
            heading: childNodes[0],
            body: childNodes.slice(1),
          });
        } else {
          result.push({
            props,
            heading: null,
            body: childNodes,
          });
        }
      }
    });
    return result;
  }, [children]);

  const [activeId, setActiveId] = useState<string>(() => {
    const initialHash = getHashTarget();
    const matched = items.find((item) => matchesItem(item.props, initialHash));
    return matched?.props.id ?? items[0]?.props.id ?? '';
  });

  useEffect(() => {
    const selectByHash = (rawHash: string, scroll: boolean) => {
      const hash = decodeURIComponent(rawHash.replace(/^#/, ''));
      if (!hash) return;
      const matched = items.find((item) => matchesItem(item.props, hash));
      if (!matched) return;
      setActiveId(matched.props.id);
      if (scroll) {
        const browser = document.getElementById('model-config-browser-top');
        if (browser) {
          browser.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };

    const onHashChange = () => selectByHash(window.location.hash, true);

    // Intercept same-page TOC / anchor clicks so switching works even on repeat clicks.
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest('a[href]');
      if (!link) return;
      const href = link.getAttribute('href');
      if (!href) return;
      const url = new URL(href, window.location.href);
      if (
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        url.search === window.location.search &&
        url.hash
      ) {
        const hash = decodeURIComponent(url.hash.replace(/^#/, ''));
        if (items.some((item) => matchesItem(item.props, hash))) {
          selectByHash(url.hash, true);
        }
      }
    };

    selectByHash(window.location.hash, false);
    window.addEventListener('hashchange', onHashChange);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      document.removeEventListener('click', onClick, true);
    };
  }, [items]);

  if (import.meta.env.SSG_MD) {
    return (
      <>
        {items.map(({ props, body }) => (
          <section key={props.id} id={props.id}>
            <h3>{props.title}</h3>
            <ModelConfigBody item={props} body={body} isZh={isZh} />
          </section>
        ))}
      </>
    );
  }

  const activeEntry =
    items.find((item) => item.props.id === activeId) ?? items[0];
  const activeItem = activeEntry?.props;
  const activeLogo = activeItem?.family
    ? getGroundingSeriesLogo(activeItem.family)
    : undefined;
  const activeHighlight = activeItem?.family
    ? getGroundingAccuracyHighlight(activeItem.family)
    : undefined;

  const handleSelect = (item: ModelConfigItemProps) => {
    setActiveId(item.id);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#${item.id}`);
    }
  };

  return (
    <div id="model-config-browser-top" className="model-config-browser">
      {/* Keep real Markdown headings in the DOM (visually hidden) so Rspress TOC extracts and tracks them. */}
      <div className="model-config-toc-anchors" aria-hidden="true">
        {items.map(({ props, heading }) => (
          <div key={props.id}>
            {heading ? heading : <span id={props.id} />}
            {props.aliases?.map((alias) => (
              <span key={alias} id={alias} />
            ))}
          </div>
        ))}
      </div>

      <div
        className="model-config-grid"
        role="tablist"
        aria-label={isZh ? '支持的模型列表' : 'Supported models'}
      >
        {items.map(({ props: item }) => {
          const isActive = item.id === activeItem?.id;
          const logo = item.family
            ? getGroundingSeriesLogo(item.family)
            : undefined;

          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls="model-config-detail-panel"
              className={`model-grid-card${isActive ? ' is-active' : ''}`}
              onClick={() => handleSelect(item)}
              title={getItemDescription(item)}
            >
              {logo ? (
                <span className="model-grid-card-logo" aria-hidden="true">
                  <img
                    src={logo}
                    alt=""
                    className="no-zoom"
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
            </button>
          );
        })}
      </div>

      {activeEntry && activeItem ? (
        <div
          id="model-config-detail-panel"
          className="model-detail-panel"
          role="tabpanel"
        >
          <div className="model-detail-header">
            <div className="model-detail-identity">
              {activeLogo ? (
                <span className="model-detail-logo" aria-hidden="true">
                  <img
                    src={activeLogo}
                    alt=""
                    className="no-zoom"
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
