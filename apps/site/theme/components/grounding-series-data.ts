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

export interface GroundingAccuracyHighlight {
  model: string;
  accuracy: string;
  accuracyValue: number;
  logo?: string;
}

const topAccuracyBySeries = new Map<
  string,
  { model: string; accuracy: number }
>();

for (const entry of groundingAccuracyData.models) {
  const current = topAccuracyBySeries.get(entry.series);
  if (!current || entry.accuracy > current.accuracy) {
    topAccuracyBySeries.set(entry.series, {
      model: entry.model,
      accuracy: entry.accuracy,
    });
  }
}

export function getGroundingAccuracyHighlight(
  name?: ModelLogoSeries,
): GroundingAccuracyHighlight | undefined {
  if (!name) return undefined;
  const top = topAccuracyBySeries.get(name);
  if (!top) return undefined;
  return {
    model: top.model,
    accuracy: `${top.accuracy.toFixed(1)}%`,
    accuracyValue: top.accuracy,
    logo: getGroundingSeriesLogo(name),
  };
}
