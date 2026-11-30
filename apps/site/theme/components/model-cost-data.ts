/**
 * Placeholder model pricing & vision-token estimation data for the homepage
 * interactive "Multiple Model + $1 Cost Calculator" showcase.
 *
 * NOTE: Verify and update `inputPricePer1MUsd`, `outputPricePer1MUsd`, and
 * `patchSize` against final provider pricing before launch.
 */

export interface ShowcaseModel {
  id: string;
  name: string;
  provider: string;
  docAnchor: string;
  /** Placeholder USD per 1M input tokens */
  inputPricePer1MUsd: number;
  /** Placeholder USD per 1M output tokens */
  outputPricePer1MUsd: number;
  /** Approximate vision patch size in pixels (e.g. 28 or 32) */
  patchSize: number;
  tag?: 'recommended' | 'experimental' | 'open-weights';
}

export interface ResolutionPreset {
  id: string;
  label: string;
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
}

export interface CostEstimate {
  imageTokens: number;
  totalInputTokens: number;
  outputTokens: number;
  costPerScreenshotUsd: number;
  screenshotsPerDollar: number;
  tasksPerDollar: number;
}

export const PROMPT_OVERHEAD_TOKENS = 650;
export const AVG_OUTPUT_TOKENS = 80;
export const STEPS_PER_TASK_ESTIMATE = 10;

export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  {
    id: 'mobile',
    label: 'Mobile',
    width: 720,
    height: 1280,
    orientation: 'portrait',
  },
  {
    id: 'web',
    label: 'Web',
    width: 1280,
    height: 720,
    orientation: 'landscape',
  },
];

/**
 * All supported models documented in `model-api-setup.mdx`.
 * Pricing values are placeholders to be verified before release.
 */
export const SHOWCASE_MODELS: readonly ShowcaseModel[] = [
  {
    id: 'doubao-seed-model',
    name: 'Doubao-Seed-2.1 Turbo',
    provider: 'Doubao',
    docAnchor: '#doubao-seed-model',
    inputPricePer1MUsd: 0.44, // Placeholder (~¥3 / 1M @ ¥6.8/$1)
    outputPricePer1MUsd: 2.21, // Placeholder (~¥15 / 1M @ ¥6.8/$1)
    patchSize: 28,
    tag: 'recommended',
  },
  {
    id: 'qwen',
    name: 'Qwen3.7 Plus',
    provider: 'Qwen',
    docAnchor: '#qwen',
    inputPricePer1MUsd: 0.32, // Placeholder
    outputPricePer1MUsd: 1.28, // Placeholder
    patchSize: 28,
    tag: 'recommended',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek V4.1 Flash',
    provider: 'DeepSeek',
    docAnchor: '#deepseek',
    inputPricePer1MUsd: 0.14, // Placeholder
    outputPricePer1MUsd: 0.28, // Placeholder
    patchSize: 28,
  },
  {
    id: 'gemini',
    name: 'Gemini 3.5 Flash',
    provider: 'Google Gemini',
    docAnchor: '#gemini',
    inputPricePer1MUsd: 0.3, // Placeholder
    outputPricePer1MUsd: 1.2, // Placeholder
    patchSize: 32,
  },
  {
    id: 'gpt',
    name: 'GPT-6 Sol',
    provider: 'OpenAI GPT',
    docAnchor: '#gpt',
    inputPricePer1MUsd: 1.25, // Placeholder
    outputPricePer1MUsd: 5.0, // Placeholder
    patchSize: 32,
  },
  {
    id: 'kimi',
    name: 'Kimi K3',
    provider: 'Moonshot Kimi',
    docAnchor: '#kimi',
    inputPricePer1MUsd: 0.4, // Placeholder
    outputPricePer1MUsd: 1.6, // Placeholder
    patchSize: 28,
  },
  {
    id: 'xiaomi-mimo',
    name: 'MiMo V2.6 Pro',
    provider: 'Xiaomi MiMo',
    docAnchor: '#xiaomi-mimo',
    inputPricePer1MUsd: 0.25, // Placeholder
    outputPricePer1MUsd: 1.0, // Placeholder
    patchSize: 28,
  },
  {
    id: 'glm-v',
    name: 'GLM-5V-Turbo',
    provider: 'Zhipu GLM-V',
    docAnchor: '#glm-v',
    inputPricePer1MUsd: 0.28, // Placeholder
    outputPricePer1MUsd: 1.1, // Placeholder
    patchSize: 28,
  },
  {
    id: 'stepfun',
    name: 'Step 3.7 Flash',
    provider: 'StepFun',
    docAnchor: '#stepfun',
    inputPricePer1MUsd: 0.22, // Placeholder
    outputPricePer1MUsd: 0.9, // Placeholder
    patchSize: 28,
  },
  {
    id: 'ant-ling',
    name: 'Ling-3.2-flash',
    provider: 'Ant Ling',
    docAnchor: '#ant-ling',
    inputPricePer1MUsd: 0.2, // Placeholder
    outputPricePer1MUsd: 0.8, // Placeholder
    patchSize: 28,
  },
  {
    id: 'tencent-hy',
    name: 'Hy4',
    provider: 'Tencent HY',
    docAnchor: '#tencent-hy',
    inputPricePer1MUsd: 0.3, // Placeholder
    outputPricePer1MUsd: 1.2, // Placeholder
    patchSize: 28,
  },
  {
    id: 'jev',
    name: 'Jev 1.14.0',
    provider: 'Jev',
    docAnchor: '#jev',
    inputPricePer1MUsd: 0.042, // Placeholder
    outputPricePer1MUsd: 0.0, // Placeholder
    patchSize: 28,
    tag: 'experimental',
  },
  {
    id: 'auto-glm',
    name: 'AutoGLM-Phone-9B',
    provider: 'AutoGLM',
    docAnchor: '#auto-glm',
    inputPricePer1MUsd: 0.15, // Placeholder
    outputPricePer1MUsd: 0.45, // Placeholder
    patchSize: 28,
    tag: 'open-weights',
  },
  {
    id: 'ui-tars',
    name: 'UI-TARS 1.5',
    provider: 'UI-TARS',
    docAnchor: '#ui-tars',
    inputPricePer1MUsd: 0.18, // Placeholder
    outputPricePer1MUsd: 0.54, // Placeholder
    patchSize: 28,
    tag: 'open-weights',
  },
];

export const AUTO_PLAY_SEQUENCE: readonly {
  modelId: string;
  resolutionId: string;
}[] = [
  { modelId: 'doubao-seed-model', resolutionId: 'mobile' },
  { modelId: 'qwen', resolutionId: 'web' },
  { modelId: 'gemini', resolutionId: 'mobile' },
  { modelId: 'deepseek', resolutionId: 'web' },
  { modelId: 'gpt', resolutionId: 'web' },
  { modelId: 'kimi', resolutionId: 'mobile' },
];

export function estimateModelCost(
  model: ShowcaseModel,
  resolution: ResolutionPreset,
): CostEstimate {
  const imageTokens = Math.max(
    256,
    Math.ceil(
      (resolution.width * resolution.height) /
        (model.patchSize * model.patchSize),
    ),
  );
  const totalInputTokens = imageTokens + PROMPT_OVERHEAD_TOKENS;
  const outputTokens = AVG_OUTPUT_TOKENS;

  const costPerScreenshotUsd =
    (totalInputTokens * model.inputPricePer1MUsd +
      outputTokens * model.outputPricePer1MUsd) /
    1_000_000;

  const screenshotsPerDollar =
    costPerScreenshotUsd > 0 ? Math.floor(1 / costPerScreenshotUsd) : 0;
  const tasksPerDollar = Math.floor(
    screenshotsPerDollar / STEPS_PER_TASK_ESTIMATE,
  );

  return {
    imageTokens,
    totalInputTokens,
    outputTokens,
    costPerScreenshotUsd,
    screenshotsPerDollar,
    tasksPerDollar,
  };
}
