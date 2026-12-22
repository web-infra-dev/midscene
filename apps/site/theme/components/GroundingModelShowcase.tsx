import { useLang } from '@rspress/core/runtime';
import { Link } from '@rspress/core/theme-original';
import {
  ArrowRight,
  BarChart3,
  Calculator,
  Check,
  ChevronDown,
  type LucideIcon,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useI18n, useI18nUrl } from '../i18n';
import './GroundingModelShowcase.css';
import {
  GROUNDING_LOCATES_PER_TEST,
  type ScreenshotResolution,
  type ScreenshotTokenMetrics,
  estimateGroundingAtResolution,
} from './grounding-budget';
import metrics from './grounding-home-metrics.json';

type Model = {
  model: string;
  family: string;
};

const chatGptApiCredit = {
  model: 'gpt-6-luna',
  family: 'GPT',
  budgetDollars: 100,
  // OpenAI standard API prices, independent of the benchmark provider.
  // https://developers.openai.com/api/docs/models/gpt-6-luna
  pricing: { inputPerToken: 0.1 / 1_000_000, outputPerToken: 0.5 / 1_000_000 },
};
const chatGptApiCreditGuide =
  'https://developers.openai.com/api/docs/guides/chatgpt-api-credits';

const platformOrder = ['mobile', 'web'] as const;
type Platform = (typeof platformOrder)[number];

const platformOptions = {
  mobile: {
    name: 'Mobile',
    Icon: Smartphone,
    resolutions: [
      [720, 1280],
      [1080, 1920],
      [1170, 2532],
    ],
  },
  web: {
    name: 'Web',
    Icon: Monitor,
    resolutions: [
      [1280, 720],
      [1920, 1080],
      [2560, 1440],
    ],
  },
} as const;

const models: Model[] = metrics.models;
const familyLogos: Record<string, string> = metrics.familyLogos;
const screenshotTokenMetrics: Record<
  string,
  ScreenshotTokenMetrics | undefined
> = metrics.screenshotTokenSamples;
// Featured family representatives, ordered from highest to lowest report Economy.
const featured = [
  'seed-2.0-mini',
  'deepseek-v4.1-flash',
  'hy4-flash',
  'ling-3.2-flash',
  'gpt-6-luna',
  'mimo-v2.6-flash',
  'qwen3.8-flash',
  'step-3.7-flash',
  'gemini-3.8-flash',
  'kimi-k3',
].flatMap((name) => models.filter(({ model }) => model === name));

const modelsByFamily = new Map<string, Model[]>();
for (const row of models) {
  const group = modelsByFamily.get(row.family);
  if (group) group.push(row);
  else modelsByFamily.set(row.family, [row]);
}
for (const group of modelsByFamily.values()) {
  group.sort((left, right) => right.model.localeCompare(left.model, 'en'));
}
const modelGroups = [...modelsByFamily].sort(([left], [right]) =>
  left.localeCompare(right, 'en'),
);

const modelFamilies: Record<string, { setupAnchor: string; prefix?: string }> =
  {
    DeepSeek: { setupAnchor: 'deepseek', prefix: 'deepseek-' },
    Doubao: { setupAnchor: 'doubao-seed-model', prefix: 'seed-' },
    Gemini: { setupAnchor: 'gemini', prefix: 'gemini-' },
    GPT: { setupAnchor: 'gpt', prefix: 'gpt-' },
    Hunyuan: { setupAnchor: 'tencent-hy' },
    Jev: { setupAnchor: 'jev', prefix: 'jev-' },
    Kimi: { setupAnchor: 'kimi', prefix: 'kimi-' },
    Ling: { setupAnchor: 'ant-ling', prefix: 'ling-' },
    Meta: { setupAnchor: 'muse-ember' },
    MiMo: { setupAnchor: 'xiaomi-mimo', prefix: 'mimo-' },
    Qwen: { setupAnchor: 'qwen', prefix: 'qwen' },
    StepFun: { setupAnchor: 'stepfun', prefix: 'step-' },
  };

const wholeNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

function formatTokenCount(value: number | undefined) {
  return value === undefined ? '—' : wholeNumber.format(value);
}

function formatResolution([width, height]: ScreenshotResolution) {
  return `${width} × ${height}`;
}

function ResolutionMenu({
  label,
  platform,
  value,
  Icon,
  onChange,
}: {
  label: string;
  platform: Platform;
  value: string;
  Icon: LucideIcon;
  onChange: (nextPlatform: Platform, resolution: ScreenshotResolution) => void;
}) {
  const menuId = useId();
  const resolutionRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLMenuElement>(null);
  const [open, setOpen] = useState(false);

  const flatOptions = platformOrder.flatMap((itemPlatform) =>
    platformOptions[itemPlatform].resolutions.map((resolution) => ({
      platform: itemPlatform,
      resolution,
    })),
  );

  useEffect(() => {
    if (!open) return;

    menuRef.current
      ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true });

    function dismissOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !resolutionRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }

    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open]);

  function closeMenu() {
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  function handleOptionKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    const last = flatOptions.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        closeMenu();
        return;
      case 'Tab':
        closeMenu();
        return;
      case 'ArrowUp':
        nextIndex = Math.max(0, index - 1);
        break;
      case 'ArrowDown':
        nextIndex = Math.min(last, index + 1);
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    menuRef.current?.querySelectorAll('button')[nextIndex]?.focus();
  }

  let optionCursor = 0;

  return (
    <div className="grounding-showcase__resolution" ref={resolutionRef}>
      <button
        className="grounding-showcase__tag grounding-showcase__resolution-trigger"
        ref={triggerRef}
        type="button"
        aria-label={`${label} ${platformOptions[platform].name} ${value}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={open ? closeMenu : () => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon size={14} strokeWidth={1.5} aria-hidden="true" />
        <span>{value}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && (
        <menu
          className="grounding-showcase__resolution-menu"
          id={menuId}
          ref={menuRef}
          role="menu"
          tabIndex={-1}
          aria-label={label}
        >
          {platformOrder.map((groupPlatform) => {
            const {
              name,
              Icon: GroupIcon,
              resolutions,
            } = platformOptions[groupPlatform];
            return (
              <li key={groupPlatform} role="presentation">
                <div className="grounding-showcase__resolution-group">
                  <GroupIcon size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{name}</span>
                </div>
                <ul
                  className="grounding-showcase__resolution-sublist"
                  aria-label={name}
                >
                  {resolutions.map((resolution) => {
                    const text = formatResolution(resolution);
                    const selected =
                      groupPlatform === platform && text === value;
                    const currentIndex = optionCursor++;
                    return (
                      <li key={`${groupPlatform}-${text}`} role="presentation">
                        <button
                          type="button"
                          role="menuitemradio"
                          tabIndex={-1}
                          aria-checked={selected}
                          onClick={() => {
                            onChange(groupPlatform, resolution);
                            closeMenu();
                          }}
                          onKeyDown={(event) =>
                            handleOptionKeyDown(event, currentIndex)
                          }
                        >
                          <span className="grounding-showcase__resolution-option">
                            <GroupIcon
                              size={13}
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            <span>{text}</span>
                          </span>
                          {selected && <Check size={14} aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </menu>
      )}
    </div>
  );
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

export function GroundingModelShowcase({
  showSourceLink = true,
  showChatGptApiCredit = false,
}: {
  showSourceLink?: boolean;
  showChatGptApiCredit?: boolean;
} = {}) {
  const lang = useLang();
  const t = useI18n();
  const tUrl = useI18nUrl();
  const featuredPanelId = useId();
  const familyPanelId = useId();
  const prioritizeChatGptCredit = showChatGptApiCredit && lang === 'en';
  const [selected, setSelected] = useState<Model>(() =>
    prioritizeChatGptCredit ? chatGptApiCredit : (featured[0] ?? models[0]),
  );
  const [view, setView] = useState<'featured' | 'family'>('featured');
  const [platform, setPlatform] = useState<Platform>('mobile');
  const [selectedResolutions, setSelectedResolutions] = useState<
    Record<Platform, ScreenshotResolution>
  >({
    mobile: platformOptions.mobile.resolutions[0],
    web: platformOptions.web.resolutions[0],
  });
  const reportUrl = tUrl('/model-comparison');

  if (import.meta.env.SSG_MD) {
    return (
      <p>
        <Link href={tUrl('/model-selection')}>{t('modelSupportedLink')}</Link>
        {' · '}
        <Link href={reportUrl}>{t('groundingShowcaseSource')}</Link>
      </p>
    );
  }

  const { model, family } = selected;
  const usesChatGptCredit = selected === chatGptApiCredit;
  const creditAmount = `$${chatGptApiCredit.budgetDollars}`;
  const { Icon: PlatformIcon } = platformOptions[platform];
  const resolution = selectedResolutions[platform];
  const resolutionLabel = formatResolution(resolution);
  const tokenMetrics = screenshotTokenMetrics[model];
  const estimate = estimateGroundingAtResolution(
    resolution,
    usesChatGptCredit && tokenMetrics
      ? { ...tokenMetrics, pricing: chatGptApiCredit.pricing }
      : tokenMetrics,
    usesChatGptCredit ? chatGptApiCredit.budgetDollars : undefined,
  );
  const budget = estimate?.budget;
  const locates =
    budget === 'free'
      ? '∞'
      : budget
        ? `≈${wholeNumber.format(budget.locates)}`
        : '—';
  const tests =
    budget === 'free'
      ? '∞'
      : budget
        ? `≈ ${wholeNumber.format(budget.tests)}`
        : '—';
  const setupAnchor = modelFamilies[family]?.setupAnchor;
  const renderModelButton = (row: Model) => {
    const prefix = modelFamilies[row.family]?.prefix;
    const name =
      prefix && row.model.startsWith(prefix)
        ? row.model.slice(prefix.length)
        : row.model;
    return (
      <button
        key={row.model}
        type="button"
        title={row.model}
        aria-pressed={!usesChatGptCredit && model === row.model}
        onClick={() => setSelected(row)}
      >
        <ModelLogo family={row.family} size={18} />
        <span className="grounding-showcase__model-label">
          <strong>{name}</strong>
          <small>{row.family}</small>
        </span>
      </button>
    );
  };

  const chatGptCreditButton = showChatGptApiCredit ? (
    <button
      className="grounding-showcase__credit-option"
      type="button"
      aria-pressed={usesChatGptCredit}
      onClick={() => setSelected(chatGptApiCredit)}
    >
      <ModelLogo family={chatGptApiCredit.family} size={18} />
      <span className="grounding-showcase__model-label">
        <strong>ChatGPT Pro</strong>
        <small>
          {t('groundingShowcaseApiCreditLabel').replace(
            '{amount}',
            creditAmount,
          )}
        </small>
      </span>
    </button>
  ) : null;

  return (
    <div className="grounding-showcase">
      <div className="grounding-showcase__panel grounding-showcase__picker">
        <header>
          <h4>{t('groundingShowcaseModels')}</h4>
          <p className="grounding-showcase__support">
            {t('groundingShowcaseDesc')}
          </p>
        </header>
        <div
          className="grounding-showcase__view-tabs"
          role="tablist"
          aria-label={t('groundingShowcaseModels')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={view === 'featured'}
            aria-controls={featuredPanelId}
            onClick={() => setView('featured')}
          >
            {t('groundingShowcaseFeatured')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'family'}
            aria-controls={familyPanelId}
            onClick={() => setView('family')}
          >
            {t('groundingShowcaseByFamily')}
          </button>
        </div>
        {view === 'featured' ? (
          <div
            className="grounding-showcase__choices"
            id={featuredPanelId}
            role="tabpanel"
          >
            {prioritizeChatGptCredit && chatGptCreditButton}
            {featured.map(renderModelButton)}
            {!prioritizeChatGptCredit && chatGptCreditButton}
          </div>
        ) : (
          <div
            className="grounding-showcase__more-models"
            id={familyPanelId}
            role="tabpanel"
          >
            {modelGroups.map(([family, group]) => (
              <section className="grounding-showcase__family" key={family}>
                <h5 className="grounding-showcase__family-title">{family}</h5>
                <div className="grounding-showcase__choices">
                  {group.map(renderModelButton)}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      <div className="grounding-showcase__panel grounding-showcase__result">
        <h4 className="grounding-showcase__calculator-title">
          <Calculator size={14} strokeWidth={1.5} aria-hidden="true" />
          {t('groundingShowcaseTitle')}
        </h4>
        <div className="grounding-showcase__result-card">
          <header className="grounding-showcase__result-tags">
            <div className="grounding-showcase__tag">
              <ModelLogo family={family} size={14} />
              <span>{model}</span>
            </div>
            <ResolutionMenu
              label={t('groundingShowcaseResolution')}
              platform={platform}
              value={resolutionLabel}
              Icon={PlatformIcon}
              onChange={(nextPlatform, option) => {
                setPlatform(nextPlatform);
                setSelectedResolutions((previous) => ({
                  ...previous,
                  [nextPlatform]: option,
                }));
              }}
            />
          </header>
          <p className="grounding-showcase__locates" aria-live="polite">
            <strong>{locates}</strong>
            <span>
              {usesChatGptCredit
                ? t('groundingShowcaseApiCreditLocates').replace(
                    '{amount}',
                    creditAmount,
                  )
                : t('groundingShowcaseLocates')}
            </span>
          </p>
          <dl className="grounding-showcase__details">
            <div>
              <dt>{t('groundingShowcaseTests')}</dt>
              <dd>
                <span className="grounding-showcase__test-count">
                  <strong>{tests}</strong> {t('groundingShowcaseTestUnit')}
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
                  <strong>{formatTokenCount(estimate?.inputTokens)}</strong>{' '}
                  {t('groundingShowcaseInputTokens')}
                </span>
                <span aria-hidden="true">/</span>
                <span>
                  <strong>{formatTokenCount(estimate?.outputTokens)}</strong>{' '}
                  {t('groundingShowcaseOutputTokens')}
                </span>
              </dd>
            </div>
          </dl>
          <p className="grounding-showcase__note">
            {t('groundingShowcaseNote')}
          </p>
          {usesChatGptCredit && (
            <p className="grounding-showcase__support">
              {t('groundingShowcaseApiCreditNote')}
            </p>
          )}
        </div>
        {(setupAnchor || usesChatGptCredit) && (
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
            {usesChatGptCredit && (
              <Link
                className="grounding-showcase__link"
                href={chatGptApiCreditGuide}
              >
                {t('groundingShowcaseApiCreditGuide')}
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            )}
          </div>
        )}
      </div>

      {showSourceLink && (
        <div className="grounding-showcase__benchmark">
          <div className="grounding-showcase__benchmark-copy">
            <div className="grounding-showcase__benchmark-title">
              <BarChart3 size={15} strokeWidth={1.7} aria-hidden="true" />
              <strong>{t('groundingCardTitle')}</strong>
            </div>
            <p className="grounding-showcase__benchmark-desc">
              {t('groundingCardDesc').replace('{count}', String(models.length))}
            </p>
          </div>
          <Link className="grounding-showcase__benchmark-cta" href={reportUrl}>
            <span>{t('groundingCardCta')}</span>
            <ArrowRight size={14} strokeWidth={1.8} aria-hidden="true" />
          </Link>
        </div>
      )}
    </div>
  );
}
