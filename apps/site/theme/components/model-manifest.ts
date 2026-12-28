import type {
  ModelConfigCardProps,
  ModelProviderConfig,
} from './model-config-code';

type Locale = 'zh' | 'en';
type LocalizedString = string | Record<Locale, string>;

interface LocalizedProviderConfig
  extends Omit<ModelProviderConfig, 'name' | 'href' | 'baseUrl'> {
  name: LocalizedString;
  href?: LocalizedString;
  baseUrl: LocalizedString;
}

interface ModelManifestEntry
  extends Omit<ModelConfigCardProps, 'providers' | 'modelFamily'> {
  title: Record<Locale, string>;
  recommendedLabel: string;
  modelFamily: string;
  providers: LocalizedProviderConfig[];
}

function resolveLocalized(value: LocalizedString, locale: Locale): string {
  return typeof value === 'string' ? value : value[locale];
}

function resolveProvider(
  provider: LocalizedProviderConfig,
  locale: Locale,
): ModelProviderConfig {
  return {
    ...provider,
    name: resolveLocalized(provider.name, locale),
    href: provider.href ? resolveLocalized(provider.href, locale) : undefined,
    baseUrl: resolveLocalized(provider.baseUrl, locale),
  };
}

export const modelManifest = {
  'doubao-seed-model': {
    title: { zh: '豆包 Seed', en: 'Doubao Seed' },
    recommendedLabel: 'Doubao-Seed-Evolving',
    providers: [
      {
        name: { zh: '火山引擎', en: 'Volcano Engine' },
        href: 'https://console.volcengine.com/ark',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        modelName: 'doubao-seed-evolving',
      },
    ],
    modelFamily: 'doubao-seed',
  },
  qwen: {
    title: { zh: '千问 Qwen', en: 'Qwen' },
    recommendedLabel: 'Qwen4 Max',
    providers: [
      {
        name: { zh: '阿里云', en: 'Alibaba Cloud' },
        href: {
          zh: 'https://bailian.console.aliyun.com/',
          en: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key',
        },
        baseUrl: {
          zh: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          en: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        },
        modelName: 'qwen4-max',
      },
    ],
    openRouterModel: 'qwen/qwen4-max',
    modelFamily: 'qwen4',
  },
  deepseek: {
    title: { zh: '深度求索 DeepSeek', en: 'DeepSeek' },
    recommendedLabel: 'DeepSeek V4.1 Flash',
    providers: [
      {
        name: 'DeepSeek',
        href: 'https://platform.deepseek.com/api_keys',
        baseUrl: 'https://api.deepseek.com',
        modelName: 'deepseek-flash',
      },
    ],
    openRouterModel: 'deepseek/deepseek-v4.1-flash',
    modelFamily: 'deepseek',
  },
  gemini: {
    title: { zh: 'Google Gemini', en: 'Google Gemini' },
    recommendedLabel: 'Gemini 4 Hydrogen',
    providers: [
      {
        name: 'Google AI Studio',
        href: 'https://aistudio.google.com/apikey',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        modelName: 'gemini-4-hydrogen',
      },
    ],
    openRouterModel: 'google/gemini-4-hydrogen',
    modelFamily: 'gemini',
  },
  gpt: {
    title: { zh: 'OpenAI GPT', en: 'OpenAI GPT' },
    recommendedLabel: 'GPT-6.2 Sol',
    providers: [
      {
        name: 'OpenAI',
        href: 'https://platform.openai.com/api-keys',
        baseUrl: 'https://api.openai.com/v1',
        modelName: 'gpt-6.2-sol',
        responses: true,
      },
    ],
    openRouterModel: 'openai/gpt-6.2-sol',
    modelFamily: 'gpt-6',
  },
  kimi: {
    title: { zh: '月之暗面 Kimi', en: 'Moonshot Kimi' },
    recommendedLabel: 'Kimi K3',
    providers: [
      {
        name: 'Moonshot AI',
        href: 'https://platform.kimi.com/',
        baseUrl: 'https://api.moonshot.cn/v1',
        modelName: 'kimi-k3',
      },
    ],
    openRouterModel: 'moonshotai/kimi-k3',
    modelFamily: 'kimi3',
  },
  'xiaomi-mimo': {
    title: { zh: '小米 MiMo', en: 'Xiaomi MiMo' },
    recommendedLabel: 'MiMo V2.6 Flash',
    providers: [
      {
        name: { zh: '小米 MiMo', en: 'Xiaomi MiMo' },
        href: 'https://platform.xiaomimimo.com/',
        baseUrl: 'https://api.xiaomimimo.com/v1',
        modelName: 'mimo-v2.6-flash',
      },
    ],
    openRouterModel: 'xiaomi/mimo-v2.6-flash',
    modelFamily: 'xiaomi-mimo',
  },
  'muse-ember': {
    title: { zh: 'Meta Muse Ember', en: 'Meta Muse Ember' },
    recommendedLabel: 'Muse Ember 1.1',
    providers: [
      {
        name: 'Meta',
        href: 'https://dev.meta.ai/',
        baseUrl: 'https://api.meta.ai/v1',
        modelName: 'muse-ember-1.1',
      },
    ],
    openRouterModel: 'meta/muse-ember-1.1',
    modelFamily: 'muse-ember',
  },
  'glm-v': {
    title: { zh: '智谱 GLM-V', en: 'Zhipu GLM-V' },
    recommendedLabel: 'GLM-5V-Turbo',
    providers: [
      {
        name: { zh: 'BigModel', en: 'Z.AI' },
        href: {
          zh: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
          en: 'https://z.ai/manage-apikey/apikey-list',
        },
        baseUrl: {
          zh: 'https://open.bigmodel.cn/api/paas/v4',
          en: 'https://api.z.ai/api/paas/v4',
        },
        modelName: 'glm-5v-turbo',
      },
    ],
    openRouterModel: 'z-ai/glm-5v-turbo',
    modelFamily: 'glm-v',
  },
  stepfun: {
    title: { zh: '阶跃星辰 Step', en: 'StepFun' },
    recommendedLabel: 'Step 3.7 Flash',
    providers: [
      {
        name: 'StepFun',
        href: {
          zh: 'https://platform.stepfun.com/',
          en: 'https://platform.stepfun.ai/',
        },
        baseUrl: {
          zh: 'https://api.stepfun.com/v1',
          en: 'https://api.stepfun.ai/v1',
        },
        modelName: 'step-3.7-flash',
      },
    ],
    openRouterModel: 'stepfun/step-3.7-flash',
    modelFamily: 'step',
  },
  'ant-ling': {
    title: { zh: '蚂蚁百灵 Ling', en: 'Ant Ling' },
    recommendedLabel: 'Ling-3.2-flash',
    providers: [
      {
        name: { zh: '蚂蚁百灵', en: 'Ant Ling' },
        href: 'https://developer.ant-ling.com/',
        baseUrl: 'https://api.ant-ling.com/v1',
        modelName: 'Ling-3.2-flash',
      },
    ],
    openRouterModel: 'inclusionai/ling-3.2-flash',
    modelFamily: 'ant-ling',
  },
  'tencent-hy': {
    title: { zh: '腾讯混元 HY', en: 'Tencent HY' },
    recommendedLabel: 'Tencent HY4 Flash',
    providers: [
      {
        name: { zh: '腾讯云 TokenHub', en: 'Tencent Cloud TokenHub' },
        href: 'https://console.cloud.tencent.com/tokenhub/apikey',
        baseUrl: 'https://tokenhub.tencentmaas.com/v1',
        modelName: 'hy4-flash',
      },
    ],
    openRouterModel: 'tencent/hy4-flash',
    modelFamily: 'tencent-hy',
  },
  jev: {
    title: { zh: 'Jev', en: 'Jev' },
    recommendedLabel: 'Jev 1.14.0',
    providers: [
      {
        name: 'TypeSafe',
        href: 'https://console.typesafe.ai/',
        baseUrl: 'https://api.typesafe.ai/v1',
        modelName: 'jev-1.14.0',
      },
    ],
    openRouterModel: 'typesafe/jev-router',
    modelFamily: 'jev',
    layout: 'combined',
    purposes: ['planning', 'locate', 'insight'],
  },
} satisfies Record<string, ModelManifestEntry>;

export type ModelManifestId = keyof typeof modelManifest;

export const modelManifestIds = Object.keys(modelManifest) as ModelManifestId[];

export function modelApiSetupRoute(lang: string, id?: ModelManifestId): string {
  const base = lang === 'zh' ? '/zh/model-api-setup' : '/model-api-setup';
  return id ? `${base}/${id}` : base;
}

export function isModelApiSetupPathPage(pathname: string): boolean {
  const normalized = pathname.replace(/\.html$/, '').replace(/\/$/, '');
  return /^(\/zh)?\/model-api-setup\/[^/]+$/.test(normalized);
}

export function getModelCardConfig(
  id: ModelManifestId,
  lang: string,
): ModelConfigCardProps {
  const locale: Locale = lang === 'zh' ? 'zh' : 'en';
  const {
    title: _title,
    recommendedLabel: _label,
    providers,
    ...rest
  } = modelManifest[id];
  return {
    ...rest,
    providers: providers.map((provider) => resolveProvider(provider, locale)),
  };
}
