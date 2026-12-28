import type { BaseModelId } from './base-providers';
import type { ModelLogoSeries } from './grounding-series-data';
import { baseModelCatalog, getPublicProvidersForModel } from './model-catalog';
import type { Locale } from './model-catalog-types';
import type { ModelConfigCardProps, ModelProvider } from './model-config-code';

interface ModelManifestEntry
  extends Pick<ModelConfigCardProps, 'layout' | 'purposes'> {
  title: Record<Locale, string>;
  recommendedLabel: string;
  series: ModelLogoSeries;
  defaultModel: BaseModelId;
}

export const modelManifest = {
  'doubao-seed-model': {
    title: { zh: '豆包 Seed', en: 'Doubao Seed' },
    recommendedLabel: 'Doubao-Seed-Evolving',
    series: 'Doubao',
    defaultModel: 'seed-evolving',
  },
  qwen: {
    title: { zh: '千问 Qwen', en: 'Qwen' },
    recommendedLabel: 'Qwen4 Max',
    series: 'Qwen',
    defaultModel: 'qwen4-max',
  },
  deepseek: {
    title: { zh: '深度求索 DeepSeek', en: 'DeepSeek' },
    recommendedLabel: 'DeepSeek V4.1 Flash',
    series: 'DeepSeek',
    defaultModel: 'deepseek-v4.1-flash',
  },
  gemini: {
    title: { zh: 'Google Gemini', en: 'Google Gemini' },
    recommendedLabel: 'Gemini 4 Hydrogen',
    series: 'Gemini',
    defaultModel: 'gemini-4-hydrogen',
  },
  gpt: {
    title: { zh: 'OpenAI GPT', en: 'OpenAI GPT' },
    recommendedLabel: 'GPT-6.2 Sol',
    series: 'GPT',
    defaultModel: 'gpt-6.2-sol',
  },
  kimi: {
    title: { zh: '月之暗面 Kimi', en: 'Moonshot Kimi' },
    recommendedLabel: 'Kimi K3',
    series: 'Kimi',
    defaultModel: 'kimi-k3',
  },
  'xiaomi-mimo': {
    title: { zh: '小米 MiMo', en: 'Xiaomi MiMo' },
    recommendedLabel: 'MiMo V2.6 Pro',
    series: 'MiMo',
    defaultModel: 'mimo-v2.6-pro',
  },
  'muse-ember': {
    title: { zh: 'Meta Muse Ember', en: 'Meta Muse Ember' },
    recommendedLabel: 'Muse Ember 1.1',
    series: 'Meta',
    defaultModel: 'muse-ember-1.1',
  },
  'glm-v': {
    title: { zh: '智谱 GLM-V', en: 'Zhipu GLM-V' },
    recommendedLabel: 'GLM-5V-Turbo',
    series: 'Zhipu',
    defaultModel: 'glm-5v-turbo',
  },
  stepfun: {
    title: { zh: '阶跃星辰 Step', en: 'StepFun' },
    recommendedLabel: 'Step 3.7 Flash',
    series: 'StepFun',
    defaultModel: 'step-3.7-flash',
  },
  'ant-ling': {
    title: { zh: '蚂蚁百灵 Ling', en: 'Ant Ling' },
    recommendedLabel: 'Ling-3.2-flash',
    series: 'Ling',
    defaultModel: 'ling-3.2-flash',
  },
  'tencent-hy': {
    title: { zh: '腾讯混元 HY', en: 'Tencent HY' },
    recommendedLabel: 'Tencent HY4 Flash',
    series: 'Hunyuan',
    defaultModel: 'hy4-flash',
  },
  jev: {
    title: { zh: 'Jev', en: 'Jev' },
    recommendedLabel: 'Jev 1.16.0',
    series: 'Jev',
    defaultModel: 'jev-1.16',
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
  const entry = modelManifest[id];
  const providers = getPublicProvidersForModel(
    entry.series,
    entry.defaultModel,
    lang,
  );
  return {
    modelFamily: baseModelCatalog[entry.defaultModel].modelFamily,
    layout: entry.layout,
    purposes: entry.purposes,
    providers: providers as [ModelProvider, ...ModelProvider[]],
  };
}
