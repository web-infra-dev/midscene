import { families as presetFamilies } from '../../../../packages/cli/src/benchmark-grounding/presets/metadata.json';
import groundingAccuracyData from './grounding-accuracy.json';

export type GroundingSeriesName = keyof typeof presetFamilies;
export type ModelLogoSeries = GroundingSeriesName;

export function getGroundingSeriesLogo(
  name: ModelLogoSeries,
): string | undefined {
  const style = presetFamilies[name];
  return style && 'logo' in style ? style.logo : undefined;
}

/** Monochrome black SVGs from @lobehub/icons-static-svg need inversion on dark backgrounds. */
export function isMonochromeLogo(url?: string): boolean {
  return Boolean(
    url?.includes('@lobehub/icons-static-svg') && !url.endsWith('-color.svg'),
  );
}

export interface GroundingModelBenchmark {
  model: string;
  series: string;
  accuracy: number;
  performance: number;
  economy: number;
  balance: number;
}

export interface GroundingAccuracyHighlight {
  model: string;
  accuracy: string;
  accuracyValue: number;
  logo?: string;
}

const modelsBySeries = new Map<string, GroundingModelBenchmark[]>();

for (const entry of groundingAccuracyData.models as GroundingModelBenchmark[]) {
  const list = modelsBySeries.get(entry.series);
  if (list) {
    list.push(entry);
  } else {
    modelsBySeries.set(entry.series, [entry]);
  }
}

for (const list of modelsBySeries.values()) {
  list.sort((a, b) => b.accuracy - a.accuracy || a.performance - b.performance);
}

export function getGroundingSeriesModels(
  name?: ModelLogoSeries,
): GroundingModelBenchmark[] {
  if (!name) return [];
  return modelsBySeries.get(name) ?? [];
}

export function getGroundingAccuracyHighlight(
  name?: ModelLogoSeries,
): GroundingAccuracyHighlight | undefined {
  const top = getGroundingSeriesModels(name)[0];
  if (!top) return undefined;
  return {
    model: top.model,
    accuracy: `${top.accuracy.toFixed(1)}%`,
    accuracyValue: top.accuracy,
    logo: name ? getGroundingSeriesLogo(name) : undefined,
  };
}

function normalizeModelIdentifier(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(doubao|tencent)[\s-]+/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/\.0$/, '');
}

export function isRecommendedBenchmarkModel(
  benchmarkModel: string,
  recommendedLabel?: string,
): boolean {
  if (!recommendedLabel) return false;
  return (
    normalizeModelIdentifier(benchmarkModel) ===
    normalizeModelIdentifier(recommendedLabel)
  );
}
