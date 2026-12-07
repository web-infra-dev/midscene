import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { presetMeta } from '../presets';
import {
  type ModelCallConfig,
  type ReportMetaInput,
  reportMetaInputSchema,
} from './schemas';

const imageDataUri =
  /^data:image\/(?:png|jpeg|gif|webp|svg\+xml|avif|x-icon)(?:;base64,[A-Za-z0-9+/]+={0,2}|(?:;charset=[\w-]+|;utf8)?,[^\r\n]+)$/i;

function mergeModelMeta(models?: ReportMetaInput['models']) {
  return { ...presetMeta.models, ...models };
}

export async function prepareRunMeta(
  models: ModelCallConfig[],
  meta?: ReportMetaInput,
): Promise<ReportMetaInput> {
  const modelMeta = mergeModelMeta(meta?.models);
  const families = { ...presetMeta.families, ...meta?.families };
  const selectedFamilies = new Set<string>();
  const missing = models.flatMap(({ name, displayName = name }) => {
    const { displayFamily, reference } = modelMeta[displayName] ?? {};
    const performance = reference?.performance;
    const hasPerformance =
      performance &&
      'timeToFirstTokenMs' in performance &&
      (performance.timeToFirstTokenMs > 0 ||
        performance.outputTokensPerSecond !== 'INFINITY');
    const fields = [
      !reference?.pricing && 'pricing',
      !hasPerformance &&
        'usable performance (timeToFirstTokenMs and outputTokensPerSecond)',
    ].filter(Boolean);
    if (displayFamily?.trim()) {
      selectedFamilies.add(displayFamily);
      if (!families[displayFamily]?.logo?.trim())
        fields.push(
          `family logo (meta.families[${JSON.stringify(displayFamily)}].logo)`,
        );
    } else {
      fields.push('displayFamily for the family logo');
    }
    return fields.length
      ? [`  - ${JSON.stringify(displayName)}: missing ${fields.join(', ')}`]
      : [];
  });
  if (missing.length)
    throw new Error(
      [
        'Missing benchmark model metadata.',
        ...missing,
        'Set reference.pricing, reference.performance and displayFamily under MIDSCENE_GROUNDING_EVALUATION_CONFIG meta.models[displayName] (use name when displayName is omitted), or use a complete preset.',
        'Use a preset family with a logo or configure meta.families[displayFamily].logo.',
      ].join('\n'),
    );

  return mergeReportMeta({
    models: meta?.models,
    families: Object.fromEntries(
      [...selectedFamilies].map((family) => [family, families[family]]),
    ),
  });
}

/** Capture user data before awaiting; same-name entries replace whole entries. */
export async function mergeReportMeta(
  meta?: ReportMetaInput,
): Promise<ReportMetaInput> {
  const custom = reportMetaInputSchema.parse(meta ?? {});
  const merged = structuredClone({
    models: mergeModelMeta(custom.models),
    families: { ...presetMeta.families, ...custom.families },
  });
  const workingDirectory = process.cwd();
  await Promise.all(
    Object.keys(custom.families ?? {}).map(async (name) => {
      const family = merged.families[name];
      const { logo } = family;
      if (!logo || imageDataUri.test(logo)) return;
      if (/^https?:\/\//i.test(logo)) {
        if (!URL.canParse(logo))
          throw new Error(`Metadata family ${name}: invalid logo URL`);
        return;
      }
      if (!path.isAbsolute(logo) && /^[a-z][a-z\d+.-]*:/i.test(logo)) {
        throw new Error(
          `Metadata family ${name}: logo must be an HTTP(S) URL, local file or image data URI`,
        );
      }
      const filename = path.resolve(workingDirectory, logo);
      const mime = {
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.avif': 'image/avif',
        '.ico': 'image/x-icon',
      }[path.extname(filename).toLowerCase()];
      if (!mime)
        throw new Error(
          `Metadata family ${name}: unsupported logo image extension`,
        );
      const bytes = await readFile(filename).catch((cause) => {
        throw new Error(
          `Metadata family ${name}: cannot read logo image ${filename}`,
          {
            cause,
          },
        );
      });
      if (!bytes.length)
        throw new Error(`Metadata family ${name}: logo image is empty`);
      family.logo = `data:${mime};base64,${bytes.toString('base64')}`;
    }),
  );
  return merged;
}
