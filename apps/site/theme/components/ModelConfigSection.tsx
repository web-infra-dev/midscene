import { useLang } from '@rspress/core/runtime';
import { ChevronDown } from 'lucide-react';
import { Children, type ReactNode, useEffect, useRef } from 'react';
import {
  type ModelLogoSeries,
  getGroundingAccuracyHighlight,
  getGroundingSeriesLogo,
  isMonochromeLogo,
} from './grounding-series-data';
import { revealModelConfigSection } from './model-config-section-anchor';
import './ModelConfigSection.css';

/** Keep a Markdown heading as the first child so Rspress retains its TOC entry. */
export function ModelConfigSection({
  description,
  family,
  children,
}: {
  description: string;
  family?: ModelLogoSeries;
  children: ReactNode;
}) {
  const lang = useLang();
  const ref = useRef<HTMLDetailsElement>(null);
  const [heading, ...content] = Children.toArray(children);

  const logo = family ? getGroundingSeriesLogo(family) : undefined;
  const highlight = getGroundingAccuracyHighlight(family);
  const comparisonHref =
    lang === 'zh' ? '/zh/model-comparison' : '/model-comparison';

  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    const reveal = () => {
      if (revealModelConfigSection(section, window.location.hash)) {
        section.scrollIntoView({ block: 'start' });
      }
    };
    // Also handle selecting the current hash again after manually collapsing.
    const onClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest('a[href]');
      if (!link) return;
      const url = new URL(link.getAttribute('href')!, window.location.href);
      if (
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      ) {
        revealModelConfigSection(section, url.hash);
      }
    };
    reveal();
    window.addEventListener('hashchange', reveal);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('hashchange', reveal);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  return (
    <details ref={ref} className="model-config-section">
      <summary>
        <div className="model-config-section-identity">
          {logo && !import.meta.env.SSG_MD ? (
            <span className="model-config-section-logo" aria-hidden="true">
              <img
                src={logo}
                alt=""
                className={`no-zoom${isMonochromeLogo(logo) ? ' is-monochrome' : ''}`}
                width={22}
                height={22}
              />
            </span>
          ) : null}
          <div className="model-config-section-heading">
            <div className="model-config-section-title-row">
              {heading}
              {highlight ? (
                <a
                  className="model-config-section-badge"
                  href={comparisonHref}
                  onClick={(event) => event.stopPropagation()}
                  title={
                    lang === 'zh'
                      ? `Midscene grounding benchmark 最高准确率：${highlight.model} (${highlight.accuracy})`
                      : `Top Midscene grounding benchmark accuracy: ${highlight.model} (${highlight.accuracy})`
                  }
                >
                  {lang === 'zh'
                    ? `最高定位准确率 ${highlight.accuracy}`
                    : `Top grounding accuracy ${highlight.accuracy}`}
                </a>
              ) : null}
            </div>
            <span className="model-config-section-description">
              {description}
            </span>
          </div>
        </div>
        <span className="model-config-section-action">
          <span className="model-config-section-label">
            <span className="model-config-section-show">
              {lang === 'zh' ? '查看配置' : 'View configuration'}
            </span>
            <span className="model-config-section-hide">
              {lang === 'zh' ? '收起配置' : 'Hide configuration'}
            </span>
          </span>
          <ChevronDown
            className="model-config-section-chevron"
            size={18}
            aria-hidden="true"
          />
        </span>
      </summary>
      <div className="model-config-section-content">{content}</div>
    </details>
  );
}
