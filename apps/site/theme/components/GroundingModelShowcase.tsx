import { Link } from '@rspress/core/theme-original';
import {
  ArrowRight,
  Calculator,
  ChevronDown,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import './GroundingModelShowcase.css';
import {
  GROUNDING_LOCATES_PER_TEST,
  estimateGroundingBudget,
} from './grounding-budget';
import metrics from './grounding-home-metrics.json';

type PlatformEstimate = {
  economy: number | null;
  averageInputTokens: number | null;
  averageOutputTokens: number | null;
};

type Model = {
  model: string;
  family: string;
  platforms: Record<Platform, PlatformEstimate>;
};

const platformOrder = ['mobile', 'web'] as const;
type Platform = (typeof platformOrder)[number];

const platformOptions = {
  mobile: {
    name: 'Mobile',
    resolution: '1080 × 2400',
    Icon: Smartphone,
  },
  web: {
    name: 'Web',
    resolution: '2560 × 1440',
    Icon: Monitor,
  },
};

// Use the published Economy value before rounding to estimate a budget.
const models: Model[] = metrics.models;
const familyLogos: Record<string, string> = metrics.familyLogos;
const featured = [
  'seed-2.1-turbo',
  'qwen3.7-plus',
  'deepseek-v4.1-flash',
  'gemini-3.5-flash',
  'gpt-6-sol',
  'kimi-k3',
  'mimo-v2.6-flash',
  'step-3.7-flash',
  'hy4',
  'jev-1.14',
  'gemini-4-hydrogen',
].flatMap((name) => models.filter(({ model }) => model === name));
const featuredNames = new Set(featured.map(({ model }) => model));
const moreModels = models.filter(({ model }) => !featuredNames.has(model));

const modelFamilies: Record<string, { setupAnchor: string; prefix: string }> = {
  DeepSeek: { setupAnchor: 'deepseek', prefix: 'deepseek-' },
  Doubao: { setupAnchor: 'doubao-seed-model', prefix: 'seed-' },
  Gemini: { setupAnchor: 'gemini', prefix: 'gemini-' },
  GPT: { setupAnchor: 'gpt', prefix: 'gpt-' },
  Hunyuan: { setupAnchor: 'tencent-hy', prefix: 'hy' },
  Jev: { setupAnchor: 'jev', prefix: 'jev-' },
  Kimi: { setupAnchor: 'kimi', prefix: 'kimi-' },
  MiMo: { setupAnchor: 'xiaomi-mimo', prefix: 'mimo-' },
  Qwen: { setupAnchor: 'qwen', prefix: 'qwen' },
  StepFun: { setupAnchor: 'stepfun', prefix: 'step-' },
};

const wholeNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

function formatTokenCount(value: number | null) {
  return value === null ? '—' : wholeNumber.format(value);
}

function ModelLogo({ family, size = 20 }: { family: string; size?: number }) {
  const src = familyLogos[family];
  return src ? (
    <img
      alt=""
      src={src}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      className="grounding-showcase__logo no-zoom"
    />
  ) : null;
}

export function GroundingModelShowcase() {
  const t = useI18n();
  const tUrl = useI18nUrl();
  const moreModelsId = useId();
  const platformGroupId = useId();
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const firstExtraModelRef = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(featured[0] ?? models[0]);
  const [expanded, setExpanded] = useState(false);
  const [platform, setPlatform] = useState<Platform>('mobile');
  const reportUrl = tUrl('/grounding-benchmark');

  useEffect(() => {
    const button = disclosureRef.current;
    if (!button || button !== document.activeElement) return;
    if (expanded) {
      firstExtraModelRef.current?.focus({ preventScroll: true });
    } else {
      button.scrollIntoView({ block: 'nearest' });
    }
  }, [expanded]);

  if (import.meta.env.SSG_MD) {
    return (
      <p>
        <Link href={tUrl('/model-selection')}>{t('modelSupportedLink')}</Link>
        {' · '}
        <Link href={reportUrl}>{t('groundingShowcaseSource')}</Link>
      </p>
    );
  }

  const { model, family, platforms } = selected;
  const { economy, averageInputTokens, averageOutputTokens } =
    platforms[platform];
  const { resolution, Icon: PlatformIcon } = platformOptions[platform];
  const estimate = estimateGroundingBudget(economy);
  const setupAnchor = modelFamilies[family]?.setupAnchor;
  const renderModelButton = (row: Model) => {
    const prefix =
      row.model === 'hy4' ? undefined : modelFamilies[row.family]?.prefix;
    const name =
      prefix && row.model.startsWith(prefix)
        ? row.model.slice(prefix.length)
        : row.model;
    return (
      <button
        key={row.model}
        ref={row === moreModels[0] ? firstExtraModelRef : undefined}
        type="button"
        title={row.model}
        aria-pressed={model === row.model}
        onClick={() => setSelected(row)}
      >
        <ModelLogo family={row.family} />
        <span className="grounding-showcase__model-label">
          <strong>{name}</strong>
          <small>{row.family}</small>
        </span>
      </button>
    );
  };

  return (
    <div className="grounding-showcase">
      <div className="grounding-showcase__panel grounding-showcase__picker">
        <header>
          <h4>{t('groundingShowcaseModels')}</h4>
          <p className="grounding-showcase__support">
            {t('modelSupportedDesc')}
          </p>
        </header>
        <div className="grounding-showcase__choices">
          {featured.map(renderModelButton)}
          {moreModels.length > 0 && (
            <>
              <div
                className="grounding-showcase__more-models"
                id={moreModelsId}
                hidden={!expanded}
              >
                {expanded && moreModels.map(renderModelButton)}
              </div>
              <button
                ref={disclosureRef}
                className="grounding-showcase__toggle"
                type="button"
                aria-controls={moreModelsId}
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                <span className="grounding-showcase__model-label">
                  <span>
                    {t(
                      expanded
                        ? 'groundingShowcaseFewerModels'
                        : 'groundingShowcaseAllModels',
                    )}
                  </span>
                  {!expanded && (
                    <small>
                      +{moreModels.length} {t('groundingShowcaseMoreUnit')}
                    </small>
                  )}
                </span>
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
        <p className="grounding-showcase__roles">
          {t('groundingShowcaseRoles')}
        </p>
        <div className="grounding-showcase__links">
          {setupAnchor && (
            <Link
              className="grounding-showcase__link"
              href={tUrl(`/model-api-setup#${setupAnchor}`)}
            >
              {family} {t('groundingShowcaseProviderSetup')}
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          )}
          <Link
            className="grounding-showcase__link"
            href={tUrl('/model-selection')}
          >
            {t('modelSupportedLink')}
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="grounding-showcase__panel grounding-showcase__result">
        <h4 className="grounding-showcase__calculator-title">
          <Calculator size={14} strokeWidth={1.5} aria-hidden="true" />
          {t('groundingShowcaseTitle')}
        </h4>
        <fieldset className="grounding-showcase__platform">
          <legend>{t('groundingShowcaseResolution')}</legend>
          <div className="grounding-showcase__platform-options">
            {platformOrder.map((value) => {
              const { name, resolution, Icon } = platformOptions[value];
              return (
                <label key={value}>
                  <input
                    type="radio"
                    name={platformGroupId}
                    value={value}
                    checked={platform === value}
                    onChange={() => setPlatform(value)}
                  />
                  <span className="grounding-showcase__platform-option">
                    <strong>
                      <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
                      {name}
                    </strong>
                    <span>{resolution}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="grounding-showcase__result-card" aria-live="polite">
          <header className="grounding-showcase__result-tags">
            <div className="grounding-showcase__tag">
              <ModelLogo family={family} size={14} />
              <span>{model}</span>
            </div>
            <span className="grounding-showcase__tag">
              <PlatformIcon size={14} strokeWidth={1.5} aria-hidden="true" />
              {resolution}
            </span>
          </header>
          <p className="grounding-showcase__locates">
            <strong>
              {estimate ? `≈${wholeNumber.format(estimate.locates)}` : '—'}
            </strong>
            <span>{t('groundingShowcaseLocates')}</span>
          </p>
          <dl className="grounding-showcase__details">
            <div>
              <dt>{t('groundingShowcaseTests')}</dt>
              <dd>
                <span className="grounding-showcase__test-count">
                  <strong>
                    {estimate ? `≈ ${wholeNumber.format(estimate.tests)}` : '—'}
                  </strong>{' '}
                  {t('groundingShowcaseTestUnit')}
                </span>
                <wbr />
                <span>
                  {t('groundingShowcaseTestAssumption').replace(
                    '{steps}',
                    String(GROUNDING_LOCATES_PER_TEST),
                  )}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t('groundingShowcaseTokens')}</dt>
              <dd className="grounding-showcase__tokens">
                <span>
                  <strong>{formatTokenCount(averageInputTokens)}</strong>{' '}
                  {t('groundingShowcaseInputTokens')}
                </span>
                <span aria-hidden="true">/</span>
                <span>
                  <strong>{formatTokenCount(averageOutputTokens)}</strong>{' '}
                  {t('groundingShowcaseOutputTokens')}
                </span>
              </dd>
            </div>
          </dl>
        </div>
        <div className="grounding-showcase__footnote">
          <p>{t('groundingShowcaseNote')}</p>
          <Link className="grounding-showcase__link" href={reportUrl}>
            {t('groundingShowcaseSource')}
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  );
}
