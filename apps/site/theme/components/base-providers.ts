import type {
  ModelIdsOf,
  ProviderCatalogEntry,
  SeriesModelsMap,
} from './model-catalog-types';
import { OPENROUTER_BASE_URL } from './model-config-code';

/**
 * Canonical public model catalog grouped by series: defines exact MIDSCENE_MODEL_FAMILY and recommended flags.
 */
export const baseModels = {
  Doubao: {
    'coze-2.2-turbo': { modelFamily: 'doubao-seed' },
    'seed-evolving': { modelFamily: 'doubao-seed', recommended: true },
    'seed-2.2-turbo': { modelFamily: 'doubao-seed' },
    'seed-2.1-lite': { modelFamily: 'doubao-seed' },
    'seed-2.0-lite': { modelFamily: 'doubao-seed' },
    'seed-2.0-mini': { modelFamily: 'doubao-seed' },
  },
  Qwen: {
    'qwen3.8-max': { modelFamily: 'qwen3' },
    'qwen4-max': { modelFamily: 'qwen4', recommended: true },
    'qwen3.7-plus': { modelFamily: 'qwen3' },
    'qwen4-35b': { modelFamily: 'qwen4' },
    'qwen3.6-plus': { modelFamily: 'qwen3' },
  },
  DeepSeek: {
    'deepseek-v4.1-flash': { modelFamily: 'deepseek', recommended: true },
  },
  Gemini: {
    'gemini-helium': { modelFamily: 'gemini' },
    'gemini-4-hydrogen': { modelFamily: 'gemini', recommended: true },
    'gemini-4-neon': { modelFamily: 'gemini' },
    'gemini-4-carbon': { modelFamily: 'gemini' },
    'gemini-4-argon': { modelFamily: 'gemini' },
    'gemini-3.8-flash': { modelFamily: 'gemini' },
    'gemini-3.5-flash': { modelFamily: 'gemini' },
  },
  GPT: {
    'gpt-6.2-sol': { modelFamily: 'gpt-6', recommended: true },
    'gpt-6.2-astra': { modelFamily: 'gpt-6' },
    'gpt-6.1-terra': { modelFamily: 'gpt-6' },
    'gpt-6.1-sol': { modelFamily: 'gpt-6' },
    'gpt-6-astra': { modelFamily: 'gpt-6' },
    'gpt-6-sol': { modelFamily: 'gpt-6' },
    'gpt-6-luna': { modelFamily: 'gpt-6' },
    'gpt-5.6-terra': { modelFamily: 'gpt-5' },
    'gpt-5.6-luna': { modelFamily: 'gpt-5' },
  },
  Kimi: {
    'kimi-k3': { modelFamily: 'kimi3', recommended: true },
    'kimi-k3.1-pro': { modelFamily: 'kimi3' },
  },
  MiMo: {
    'mimo-v2.6-pro': { modelFamily: 'xiaomi-mimo', recommended: true },
    'mimo-v2.6-flash': { modelFamily: 'xiaomi-mimo' },
  },
  Meta: {
    'muse-ember-1.1': { modelFamily: 'muse-ember', recommended: true },
  },
  Zhipu: {
    'glm-5v-turbo': { modelFamily: 'glm-v', recommended: true },
    'glm-5.4': { modelFamily: 'glm-v' },
  },
  StepFun: {
    'step-3.7-flash': { modelFamily: 'step', recommended: true },
  },
  Ling: {
    'ling-3.2-flash': { modelFamily: 'ant-ling', recommended: true },
  },
  Hunyuan: {
    hy4: { modelFamily: 'tencent-hy' },
    'hy4-flash': { modelFamily: 'tencent-hy', recommended: true },
  },
  Jev: {
    'jev-1.16': { modelFamily: 'jev', recommended: true },
  },
} satisfies SeriesModelsMap;

export type BaseModelId = ModelIdsOf<typeof baseModels>;

/**
 * Default public provider catalog. Additional providers can be prepended via `extra-providers.ts`.
 */
export const baseProviders: ProviderCatalogEntry<BaseModelId>[] = [
  {
    id: 'volcengine',
    name: { zh: '火山引擎', en: 'Volcano Engine' },
    href: 'https://console.volcengine.com/ark',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    series: ['Doubao'],
    models: {
      'coze-2.2-turbo': 'coze-2-2-turbo',
      'seed-evolving': 'doubao-seed-evolving',
      'seed-2.2-turbo': 'doubao-seed-2-2-turbo',
      'seed-2.1-lite': 'doubao-seed-2-1-lite',
      'seed-2.0-lite': 'doubao-seed-2-0-lite',
      'seed-2.0-mini': 'doubao-seed-2-0-mini',
    },
  },
  {
    id: 'aliyun',
    name: { zh: '阿里云', en: 'Alibaba Cloud' },
    href: {
      zh: 'https://bailian.console.aliyun.com/',
      en: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key',
    },
    baseUrl: {
      zh: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      en: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    },
    series: ['Qwen'],
    models: {
      'qwen4-max': 'qwen4-max',
      'qwen4-35b': 'qwen4-35b',
      'qwen3.8-max': 'qwen3.8-max',
      'qwen3.7-plus': 'qwen3.7-plus',
      'qwen3.6-plus': 'qwen3.6-plus',
    },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    href: 'https://platform.deepseek.com/api_keys',
    baseUrl: 'https://api.deepseek.com',
    series: ['DeepSeek'],
    models: {
      'deepseek-v4.1-flash': 'deepseek-flash',
    },
  },
  {
    id: 'google-ai-studio',
    name: 'Google AI Studio',
    href: 'https://aistudio.google.com/apikey',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    series: ['Gemini'],
    models: {
      'gemini-helium': 'gemini-helium',
      'gemini-4-hydrogen': 'gemini-4-hydrogen',
      'gemini-4-neon': 'gemini-4-neon',
      'gemini-4-carbon': 'gemini-4-carbon',
      'gemini-4-argon': 'gemini-4-argon',
      'gemini-3.8-flash': 'gemini-3.8-flash',
      'gemini-3.5-flash': 'gemini-3.5-flash',
    },
  },
  {
    id: 'openai',
    name: 'OpenAI',
    href: 'https://platform.openai.com/api-keys',
    baseUrl: 'https://api.openai.com/v1',
    responses: true,
    series: ['GPT'],
    models: {
      'gpt-6.2-sol': 'gpt-6.2-sol',
      'gpt-6.2-astra': 'gpt-6.2-astra',
      'gpt-6.1-terra': 'gpt-6.1-terra',
      'gpt-6.1-sol': 'gpt-6.1-sol',
      'gpt-6-astra': 'gpt-6-astra',
      'gpt-6-sol': 'gpt-6-sol',
      'gpt-6-luna': 'gpt-6-luna',
      'gpt-5.6-terra': 'gpt-5.6-terra',
      'gpt-5.6-luna': 'gpt-5.6-luna',
    },
  },
  {
    id: 'moonshot',
    name: 'Moonshot AI',
    href: 'https://platform.kimi.com/',
    baseUrl: 'https://api.moonshot.cn/v1',
    series: ['Kimi'],
    models: {
      'kimi-k3': 'kimi-k3',
      'kimi-k3.1-pro': 'kimi-k3.1-pro',
    },
  },
  {
    id: 'xiaomi-mimo',
    name: { zh: '小米 MiMo', en: 'Xiaomi MiMo' },
    href: 'https://platform.xiaomimimo.com/',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    series: ['MiMo'],
    models: {
      'mimo-v2.6-pro': 'mimo-v2.6-pro',
      'mimo-v2.6-flash': 'mimo-v2.6-flash',
    },
  },
  {
    id: 'meta',
    name: 'Meta',
    href: 'https://dev.meta.ai/',
    baseUrl: 'https://api.meta.ai/v1',
    series: ['Meta'],
    models: {
      'muse-ember-1.1': 'muse-ember-1.1',
    },
  },
  {
    id: 'bigmodel',
    name: { zh: 'BigModel', en: 'Z.AI' },
    href: {
      zh: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
      en: 'https://z.ai/manage-apikey/apikey-list',
    },
    baseUrl: {
      zh: 'https://open.bigmodel.cn/api/paas/v4',
      en: 'https://api.z.ai/api/paas/v4',
    },
    series: ['Zhipu'],
    models: {
      'glm-5v-turbo': 'glm-5v-turbo',
      'glm-5.4': 'glm-5.4',
    },
  },
  {
    id: 'stepfun',
    name: 'StepFun',
    href: {
      zh: 'https://platform.stepfun.com/',
      en: 'https://platform.stepfun.ai/',
    },
    baseUrl: {
      zh: 'https://api.stepfun.com/v1',
      en: 'https://api.stepfun.ai/v1',
    },
    series: ['StepFun'],
    models: {
      'step-3.7-flash': 'step-3.7-flash',
    },
  },
  {
    id: 'ant-ling',
    name: { zh: '蚂蚁百灵', en: 'Ant Ling' },
    href: 'https://developer.ant-ling.com/',
    baseUrl: 'https://api.ant-ling.com/v1',
    series: ['Ling'],
    models: {
      'ling-3.2-flash': 'Ling-3.2-flash',
    },
  },
  {
    id: 'tencent-tokenhub',
    name: { zh: '腾讯云 TokenHub', en: 'Tencent Cloud TokenHub' },
    href: 'https://console.cloud.tencent.com/tokenhub/apikey',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    series: ['Hunyuan'],
    models: {
      hy4: 'hy4',
      'hy4-flash': 'hy4-flash',
    },
  },
  {
    id: 'typesafe',
    name: 'TypeSafe',
    href: 'https://console.typesafe.ai/',
    baseUrl: 'https://api.typesafe.ai/v1',
    series: ['Jev'],
    models: {
      'jev-1.16': 'jev-1.16.0',
    },
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    href: 'https://openrouter.ai/settings/keys',
    baseUrl: OPENROUTER_BASE_URL,
    series: [
      'Doubao',
      'Qwen',
      'DeepSeek',
      'Gemini',
      'GPT',
      'Kimi',
      'MiMo',
      'Meta',
      'Zhipu',
      'StepFun',
      'Ling',
      'Hunyuan',
      'Jev',
    ],
    models: {
      // Doubao (only models available on OpenRouter)
      'seed-2.0-mini': 'bytedance-seed/seed-2.0-mini',
      'seed-2.0-lite': 'bytedance-seed/seed-2.0-lite',
      // Qwen
      'qwen4-max': 'qwen/qwen4-max',
      'qwen4-35b': 'qwen/qwen4-35b',
      'qwen3.8-max': 'qwen/qwen3.8-max',
      'qwen3.7-plus': 'qwen/qwen3.7-plus',
      'qwen3.6-plus': 'qwen/qwen3.6-plus',
      // DeepSeek
      'deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash',
      // Gemini
      'gemini-helium': 'google/gemini-helium',
      'gemini-4-hydrogen': 'google/gemini-4-hydrogen',
      'gemini-4-neon': 'google/gemini-4-neon',
      'gemini-4-carbon': 'google/gemini-4-carbon',
      'gemini-4-argon': 'google/gemini-4-argon',
      'gemini-3.8-flash': 'google/gemini-3.8-flash',
      'gemini-3.5-flash': 'google/gemini-3.5-flash',
      // GPT
      'gpt-6.2-sol': 'openai/gpt-6.2-sol',
      'gpt-6.2-astra': 'openai/gpt-6.2-astra',
      'gpt-6.1-terra': 'openai/gpt-6.1-terra',
      'gpt-6.1-sol': 'openai/gpt-6.1-sol',
      'gpt-6-astra': 'openai/gpt-6-astra',
      'gpt-6-sol': 'openai/gpt-6-sol',
      'gpt-6-luna': 'openai/gpt-6-luna',
      'gpt-5.6-terra': 'openai/gpt-5.6-terra',
      'gpt-5.6-luna': 'openai/gpt-5.6-luna',
      // Kimi
      'kimi-k3': 'moonshotai/kimi-k3',
      'kimi-k3.1-pro': 'moonshotai/kimi-k3.1-pro',
      // MiMo
      'mimo-v2.6-pro': 'xiaomi/mimo-v2.6-pro',
      'mimo-v2.6-flash': 'xiaomi/mimo-v2.6-flash',
      // Meta
      'muse-ember-1.1': 'meta/muse-ember-1.1',
      // Zhipu
      'glm-5v-turbo': 'z-ai/glm-5v-turbo',
      'glm-5.4': 'z-ai/glm-5.4',
      // StepFun
      'step-3.7-flash': 'stepfun/step-3.7-flash',
      // Ant Ling
      'ling-3.2-flash': 'inclusionai/ling-3.2-flash',
      // Hunyuan
      hy4: 'tencent/hy4',
      'hy4-flash': 'tencent/hy4-flash',
      // Jev
      'jev-1.16': 'typesafe/jev-router',
    },
  },
];
