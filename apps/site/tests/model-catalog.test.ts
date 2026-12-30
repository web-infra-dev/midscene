import { describe, expect, it } from '@rstest/core';
import {
  allProviders,
  baseModelCatalog,
  getSeriesProvidersForModel,
  modelCatalog,
} from '../theme/components/model-catalog';
import {
  getModelCardConfig,
  modelManifest,
  modelManifestIds,
} from '../theme/components/model-manifest';

describe('model-catalog integrity', () => {
  it('every provider model exists in modelCatalog and matches declared provider.series', () => {
    for (const provider of allProviders) {
      const declaredSeries = new Set(provider.series);
      const observedSeries = new Set<string>();

      for (const [modelId, providerModelName] of Object.entries(
        provider.models,
      )) {
        if (providerModelName === undefined) continue;
        const catalogEntry = modelCatalog[modelId];
        expect(
          catalogEntry,
          `provider "${provider.id}" references unknown model "${modelId}"`,
        ).toBeDefined();
        expect(
          declaredSeries.has(catalogEntry.series),
          `provider "${provider.id}" has model "${modelId}" (series "${catalogEntry.series}") missing from provider.series`,
        ).toBe(true);
        observedSeries.add(catalogEntry.series);
      }

      for (const series of provider.series) {
        expect(
          observedSeries.has(series),
          `provider "${provider.id}" declares series "${series}" with no models in provider.models`,
        ).toBe(true);
      }
    }
  });

  it('every modelManifest entry resolves cleanly from baseModels and baseProviders', () => {
    for (const id of modelManifestIds) {
      const entry = modelManifest[id];
      const baseEntry = baseModelCatalog[entry.defaultModel];
      expect(baseEntry.series).toBe(entry.series);

      for (const lang of ['zh', 'en'] as const) {
        const card = getModelCardConfig(id, lang);
        expect(card.modelFamily).toBe(baseEntry.modelFamily);
        expect(card.providers.length).toBeGreaterThan(0);
        expect(card.providers.every((p) => !p.unavailable)).toBe(true);
      }
    }
  });

  it('marks unavailable providers when a series provider lacks the selected model', () => {
    const doubaoProviders = getSeriesProvidersForModel(
      'Doubao',
      'seed-evolving',
      'zh',
    );
    const openRouter = doubaoProviders.find((p) => p.id === 'openrouter');
    expect(openRouter?.unavailable).toBe(true);
    expect(openRouter?.unavailableMessage).toContain('seed-evolving');

    const volcengine = doubaoProviders.find((p) => p.id === 'volcengine');
    expect(volcengine?.unavailable).toBeUndefined();
    expect(volcengine?.modelName).toBe('doubao-seed-evolving');
  });
});
