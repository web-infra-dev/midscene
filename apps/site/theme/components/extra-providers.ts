import type { BaseModelId } from './base-providers';
import type {
  ModelIdsOf,
  ProviderCatalogEntry,
  SeriesModelsMap,
} from './model-catalog-types';

/** Additional models merged into the catalog (keep empty on public builds). */
export const extraModels = {} satisfies SeriesModelsMap;

export type ExtraModelId = ModelIdsOf<typeof extraModels>;
type ExtraProviderModelId = BaseModelId | ExtraModelId;

/** Additional providers prepended to the provider list (keep empty on public builds). */
export const extraProviders: ProviderCatalogEntry<ExtraProviderModelId>[] = [];
