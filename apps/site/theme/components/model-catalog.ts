import { type BaseModelId, baseModels, baseProviders } from './base-providers';
import { extraModels, extraProviders } from './extra-providers';
import {
  type ModelLogoSeries,
  getGroundingSeriesModels,
  isRecommendedBenchmarkModel,
} from './grounding-series-data';
import type {
  Locale,
  LocalizedString,
  ModelBenchmarkOverride,
  ModelCatalogEntry,
  ProviderBadgeTone,
  ProviderCatalogEntry,
  SeriesModelsMap,
} from './model-catalog-types';
import type { ModelProvider } from './model-config-code';

function flattenSeriesModels(
  ...maps: SeriesModelsMap[]
): Record<string, ModelCatalogEntry> {
  const result: Record<string, ModelCatalogEntry> = {};
  for (const map of maps) {
    for (const [series, models] of Object.entries(map)) {
      if (!models) continue;
      for (const [modelId, entry] of Object.entries(models)) {
        result[modelId] = {
          ...entry,
          series: series as ModelLogoSeries,
        };
      }
    }
  }
  return result;
}

export const baseModelCatalog: Record<string, ModelCatalogEntry> =
  flattenSeriesModels(baseModels);

export const modelCatalog: Record<string, ModelCatalogEntry> =
  flattenSeriesModels(baseModels, extraModels);

export const allProviders: ProviderCatalogEntry[] = [
  ...extraProviders,
  ...baseProviders,
];

function resolveLocalized(value: LocalizedString, locale: Locale): string {
  return typeof value === 'string' ? value : value[locale];
}

function resolveProviderEntry(
  provider: ProviderCatalogEntry,
  selectedModelId: string,
  locale: Locale,
): ModelProvider {
  const isZh = locale === 'zh';
  const name = resolveLocalized(provider.name, locale);
  const baseUrl = resolveLocalized(provider.baseUrl, locale);
  const href = provider.href
    ? resolveLocalized(provider.href, locale)
    : undefined;
  const hrefLabel = provider.hrefLabel
    ? resolveLocalized(provider.hrefLabel, locale)
    : undefined;
  const apiKey = provider.apiKey
    ? resolveLocalized(provider.apiKey, locale)
    : undefined;
  const responses =
    typeof provider.responses === 'object'
      ? { baseUrl: resolveLocalized(provider.responses.baseUrl, locale) }
      : provider.responses;

  const modelName = provider.models[selectedModelId];
  if (!modelName) {
    return {
      id: provider.id,
      name,
      href,
      hrefLabel,
      baseUrl,
      apiKey,
      responses,
      modelName: selectedModelId,
      unavailable: true,
      unavailableMessage: isZh
        ? `${name}渠道暂未提供 ${selectedModelId}，可切换其他模型或渠道查看配置。`
        : `${selectedModelId} is not available on ${name}. Try another model or provider tab to view its configuration.`,
    };
  }

  return {
    id: provider.id,
    name,
    href,
    hrefLabel,
    baseUrl,
    apiKey,
    responses,
    modelName,
    notice: provider.notice
      ? resolveLocalized(provider.notice, locale)
      : undefined,
  };
}

export function getModelFamily(modelId: string, fallback: string): string {
  return modelCatalog[modelId]?.modelFamily ?? fallback;
}

/**
 * Returns whether a model should display the "Recommended" badge.
 * Supports multiple recommended models per series via `ModelCatalogEntry.recommended`.
 */
export function isCatalogModelRecommended(
  modelId: string,
  fallbackRecommendedLabel?: string,
): boolean {
  const entry = modelCatalog[modelId];
  if (entry?.recommended !== undefined) {
    return entry.recommended;
  }
  return isRecommendedBenchmarkModel(modelId, fallbackRecommendedLabel);
}

export interface SeriesProviderTag {
  id: string;
  name: string;
  tone: ProviderBadgeTone;
}

export function getFeaturedProvidersForSeries(
  series: ModelLogoSeries | undefined,
  lang: string,
): SeriesProviderTag[] {
  if (!series) return [];
  const locale: Locale = lang === 'zh' ? 'zh' : 'en';
  return allProviders
    .filter(
      (
        provider,
      ): provider is ProviderCatalogEntry & {
        featuredBadge: ProviderBadgeTone;
      } => Boolean(provider.featuredBadge) && provider.series.includes(series),
    )
    .map((provider) => ({
      id: provider.id,
      name: resolveLocalized(provider.name, locale),
      tone: provider.featuredBadge,
    }));
}

export interface ExtraCatalogModel {
  model: string;
  benchmark?: ModelBenchmarkOverride;
}

/** Models in the catalog for a series that are not present in the public grounding benchmark JSON. */
export function getSeriesExtraModels(
  series: ModelLogoSeries | undefined,
): ExtraCatalogModel[] {
  if (!series) return [];
  const benchmarkSet = new Set(
    getGroundingSeriesModels(series).map((m) => m.model),
  );
  const result: ExtraCatalogModel[] = [];
  for (const [modelId, entry] of Object.entries(modelCatalog)) {
    if (entry.series !== series || benchmarkSet.has(modelId)) continue;
    result.push({ model: modelId, benchmark: entry.benchmark });
  }
  return result;
}

/**
 * Returns every provider (extra providers first, then base providers) declared for the given series,
 * resolved for `selectedModelId`.
 */
export function getSeriesProvidersForModel(
  series: ModelLogoSeries | undefined,
  selectedModelId: string,
  lang: string,
): ModelProvider[] {
  if (!series) return [];
  const locale: Locale = lang === 'zh' ? 'zh' : 'en';
  return allProviders
    .filter((provider) => provider.series.includes(series))
    .map((provider) => resolveProviderEntry(provider, selectedModelId, locale));
}

/**
 * Returns available base (public) providers for a single model, used by standalone preset cards
 * (such as Get Started and markdown SSG output).
 */
export function getPublicProvidersForModel(
  series: ModelLogoSeries,
  modelId: BaseModelId,
  lang: string,
): ModelProvider[] {
  const locale: Locale = lang === 'zh' ? 'zh' : 'en';
  return baseProviders
    .filter(
      (provider) =>
        provider.series.includes(series) && Boolean(provider.models[modelId]),
    )
    .map((provider) => resolveProviderEntry(provider, modelId, locale));
}
