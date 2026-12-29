import type { ModelLogoSeries } from './grounding-series-data';

export type Locale = 'zh' | 'en';
export type LocalizedString = string | Record<Locale, string>;
export type ProviderBadgeTone = 'green' | 'brand';

export interface ModelBenchmarkOverride {
  accuracy: number;
  performance?: number;
  economy?: number;
}

export interface SeriesModelEntry {
  modelFamily: string;
  recommended?: boolean;
  /** Optional local benchmark metrics for models not listed in public grounding-accuracy.json. */
  benchmark?: ModelBenchmarkOverride;
}

export interface ModelCatalogEntry extends SeriesModelEntry {
  series: ModelLogoSeries;
}

export type SeriesModelsMap = Partial<
  Record<ModelLogoSeries, Record<string, SeriesModelEntry>>
>;

export type ModelIdsOf<T extends SeriesModelsMap> = {
  [S in keyof T]: keyof NonNullable<T[S]>;
}[keyof T] &
  string;

export interface ProviderCatalogEntry<M extends string = string> {
  id: string;
  name: LocalizedString;
  baseUrl: LocalizedString;
  apiKey?: LocalizedString;
  href?: LocalizedString;
  hrefLabel?: LocalizedString;
  responses?: boolean | { baseUrl: LocalizedString };
  notice?: LocalizedString;
  /** When set, renders this provider's name as a badge on the series grid card. */
  featuredBadge?: ProviderBadgeTone;
  /** Declarative list of series where this provider appears as a tab. */
  series: ModelLogoSeries[];
  /** Canonical model ID -> provider-specific model name. */
  models: Partial<Record<M, string>>;
}
