import { useLang } from '@rspress/core/runtime';
import { CodeBlockRuntime } from '@rspress/core/theme';
import { CircleHelp } from 'lucide-react';
import { useId, useState } from 'react';
import {
  type ModelConfigCardProps,
  type ModelProtocol,
  type ModelPurpose,
  PUBLIC_SITE_ORIGIN,
  buildCombinedModelConfigCode,
  buildModelConfigCode,
  getModelProviders,
  resolveModelConfig,
} from './model-config-code';
import { type ModelManifestId, getModelCardConfig } from './model-manifest';
import './ModelConfigCard.css';

const purposeOrder: ModelPurpose[] = [
  'default',
  'locate',
  'planning',
  'insight',
];

const copy = {
  en: {
    provider: 'Provider',
    getApiKey: 'Get API key',
    useAs: 'Use as',
    protocol: 'Protocol',
    protocolHelp: 'Learn about Chat and Responses APIs',
    purposeHelp: 'Learn about configuring models by intent',
    purposes: {
      default: 'Default model',
      locate: 'Locate model',
      planning: 'Planning model',
      insight: 'Insight model',
    },
  },
  zh: {
    provider: '供应商',
    getApiKey: '获取 API Key',
    useAs: '用作',
    protocol: '协议类型',
    protocolHelp: '了解 Chat 和 Responses API 的区别',
    purposeHelp: '了解如何按意图配置模型',
    purposes: {
      default: '默认模型',
      locate: '定位模型',
      planning: 'Planning 模型',
      insight: 'Insight 模型',
    },
  },
};

export type ModelConfigCardInput =
  | (ModelConfigCardProps & { embed?: boolean })
  | {
      preset: ModelManifestId;
      purposes?: ModelPurpose[];
      embed?: boolean;
    };

export function ModelConfigCard(input: ModelConfigCardInput) {
  const lang = useLang();
  const embed = Boolean(input.embed);
  const presetProps =
    'preset' in input ? getModelCardConfig(input.preset, lang) : undefined;
  const props: ModelConfigCardProps = presetProps
    ? {
        ...presetProps,
        purposes: input.purposes ?? presetProps.purposes,
      }
    : (input as ModelConfigCardProps);
  const text = lang === 'zh' ? copy.zh : copy.en;
  const docPrefix = lang === 'zh' ? '/zh' : '';
  const docBase = `${embed ? PUBLIC_SITE_ORIGIN : ''}${docPrefix}`;
  const helpLinkProps = embed
    ? { target: '_blank' as const, rel: 'noreferrer' }
    : {};
  const purposeSelectId = useId();

  const providers = getModelProviders(props);
  const purposes = props.purposes ?? purposeOrder;
  const combined = props.layout === 'combined';

  const [providerIndex, setProviderIndex] = useState(() => {
    const firstAvailable = providers.findIndex((item) => !item.unavailable);
    return firstAvailable >= 0 ? firstAvailable : 0;
  });
  const [purpose, setPurpose] = useState<ModelPurpose>(purposes[0]);
  const [selectedProtocol, setProtocol] =
    useState<ModelProtocol>('openai-chat');

  const activeProviderIndex =
    providerIndex < providers.length ? providerIndex : 0;
  const provider = providers[activeProviderIndex];

  // SSG-MD renders pages to Markdown for LLMs. The toolbar is interactive, so
  // list every provider with its key link and configuration instead.
  if (import.meta.env.SSG_MD) {
    return (
      <>
        {providers.map((item) => {
          const itemConfig = resolveModelConfig(props, item);
          const itemCode = combined
            ? buildCombinedModelConfigCode(itemConfig, purposes, 'openai-chat')
            : buildModelConfigCode(itemConfig, purposes[0], 'openai-chat');
          return (
            <div key={item.name}>
              <p>
                <strong>{item.name}</strong>
                {item.href ? (
                  <>
                    {' ('}
                    <a href={item.href}>{item.hrefLabel ?? text.getApiKey}</a>
                    {')'}
                  </>
                ) : null}
              </p>
              <CodeBlockRuntime lang="bash" code={itemCode} />
            </div>
          );
        })}
      </>
    );
  }

  const isUnavailable = Boolean(provider.unavailable);
  const config = resolveModelConfig(props, provider);
  const showProtocolSwitch =
    !isUnavailable && Boolean(config.responses) && !config.protocol;
  // Providers without a Responses API always fall back to Chat.
  const protocol = showProtocolSwitch ? selectedProtocol : 'openai-chat';
  const code = isUnavailable
    ? ''
    : combined
      ? buildCombinedModelConfigCode(config, purposes, protocol)
      : buildModelConfigCode(config, purpose, protocol);

  return (
    <div className="model-config-card">
      <div className="model-config-toolbar">
        <div className="model-config-toolbar-group model-config-toolbar-tabs">
          {providers.length > 1 ? (
            <fieldset
              className="model-config-segmented-track"
              aria-label={text.provider}
            >
              {providers.map((item, index) => (
                <button
                  key={item.name}
                  type="button"
                  aria-pressed={index === activeProviderIndex}
                  className={item.unavailable ? 'is-unavailable' : undefined}
                  onClick={() => setProviderIndex(index)}
                >
                  {item.name}
                </button>
              ))}
            </fieldset>
          ) : (
            <span className="model-config-provider-name">{provider.name}</span>
          )}
          {!isUnavailable && provider.href && (
            <>
              <span className="model-config-divider" aria-hidden="true" />
              <a
                className="model-config-provider-link"
                href={provider.href}
                target="_blank"
                rel="noreferrer"
              >
                {provider.hrefLabel ?? text.getApiKey} ↗
              </a>
            </>
          )}
        </div>
        <div className="model-config-toolbar-group model-config-toolbar-actions">
          {showProtocolSwitch && (
            <div className="model-config-segmented model-config-protocol-tabs">
              <span className="model-config-visually-hidden">
                {text.protocol}
              </span>
              <fieldset
                className="model-config-segmented-track"
                aria-label={text.protocol}
              >
                {(['openai-chat', 'openai-responses'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={protocol === value}
                    onClick={() => setProtocol(value)}
                  >
                    {value === 'openai-responses' ? 'Responses' : 'Chat'}
                  </button>
                ))}
              </fieldset>
              <a
                className="model-config-help"
                href={`${docBase}/model-config#model-api-type`}
                aria-label={text.protocolHelp}
                title={text.protocolHelp}
                {...helpLinkProps}
              >
                <CircleHelp size={14} aria-hidden="true" />
              </a>
            </div>
          )}
          {!isUnavailable && !combined && purposes.length > 1 && (
            <span className="model-config-purpose">
              <label className="model-config-label" htmlFor={purposeSelectId}>
                {text.useAs}
              </label>
              <select
                id={purposeSelectId}
                value={purpose}
                onChange={(event) =>
                  setPurpose(event.target.value as ModelPurpose)
                }
              >
                {purposes.map((value) => (
                  <option key={value} value={value}>
                    {text.purposes[value]}
                  </option>
                ))}
              </select>
              <a
                className="model-config-help"
                href={`${docBase}/model-config#dedicated-models`}
                aria-label={text.purposeHelp}
                title={text.purposeHelp}
                {...helpLinkProps}
              >
                <CircleHelp size={14} aria-hidden="true" />
              </a>
            </span>
          )}
        </div>
      </div>
      {!isUnavailable && provider.notice ? (
        <div className="model-config-notice">{provider.notice}</div>
      ) : null}
      {isUnavailable ? (
        <output className="model-config-unavailable">
          {provider.unavailableMessage ??
            (lang === 'zh'
              ? `${provider.name}渠道暂未提供该模型`
              : `This model is not available on ${provider.name}.`)}
        </output>
      ) : (
        /* Remount on change so the unhighlighted fallback never shows stale code. */
        <CodeBlockRuntime key={code} lang="bash" code={code} wrapCode />
      )}
    </div>
  );
}
