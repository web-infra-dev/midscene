import { countBy, sum } from 'es-toolkit';
import type { Profile, ReportMeta, Result } from './schemas';

const nonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

type ModelMetadata = NonNullable<ReportMeta['models']>[string];
type Platform = Result['input']['platform'];
type MetricTally = { count: number; units: bigint };

const float = new Float64Array(1);
const floatBits = new BigUint64Array(float.buffer);

// An IEEE-754 sample is an integer multiple of 2^-1074. Summing in
// these units gives the same result with or without platform grouping.
function sampleUnits(value: number): bigint {
  float[0] = value;
  const bits = floatBits[0];
  const exponent = (bits >> 52n) & 0x7ffn;
  const fraction = bits & ((1n << 52n) - 1n);
  return exponent ? ((1n << 52n) | fraction) << (exponent - 1n) : fraction;
}

function valueFromUnits(units: bigint, count = 1): number {
  const divisor = BigInt(count);
  const shift = Math.max(0, (units / divisor).toString(2).length - 53);
  const scaledDivisor = divisor << BigInt(shift);
  const significand = units / scaledDivisor;
  const remainder = (units % scaledDivisor) * 2n;
  const increment =
    remainder > scaledDivisor ||
    (remainder === scaledDivisor && significand % 2n !== 0n);
  return Number(significand + (increment ? 1n : 0n)) * 2 ** (shift - 1074);
}

function tallyMetric(values: (number | null | undefined)[]): MetricTally {
  const samples = values.filter(nonnegative);
  return {
    count: samples.length,
    units: samples.reduce((units, value) => units + sampleUnits(value), 0n),
  };
}

function combineMetric(a: MetricTally, b: MetricTally): MetricTally {
  return { count: a.count + b.count, units: a.units + b.units };
}

function finishMetric({ count, units }: MetricTally) {
  return {
    count,
    average: count
      ? Math.min(Number.MAX_VALUE, valueFromUnits(units, count))
      : null,
    total: Math.min(Number.MAX_VALUE, valueFromUnits(units)),
  };
}

/** Zero is a sample; absent, negative and non-finite measurements are not. */
export function summarizeMetric(values: (number | null | undefined)[]) {
  return finishMetric(tallyMetric(values));
}

/** Model-equally-weighted median, before display rounding or chart transforms. */
export function median(values: (number | null | undefined)[]): number | null {
  const sorted = values.filter(nonnegative).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : sorted[middle - 1] / 2 + sorted[middle] / 2;
}

function sumKnown(profiles: Profile[], key: keyof Profile): number | undefined {
  const values = profiles.map((profile) => profile[key]).filter(nonnegative);
  return values.length ? Math.min(Number.MAX_VALUE, sum(values)) : undefined;
}

function completeUsage(profiles: Profile[]) {
  return (
    profiles.length > 0 &&
    profiles.every((profile) => profile.usageStatus === 'complete')
  );
}

function ratio(numerator: number, denominator: number | null) {
  if (denominator === null || !Number.isFinite(denominator) || denominator <= 0)
    return null;
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
}

function tallyEconomy(profiles: Profile[]) {
  let inputUnits = 0n;
  let outputUnits = 0n;
  let count = 0;
  for (const profile of profiles) {
    const { usageStatus, totalPromptTokens, totalCompletionTokens } = profile;
    if (
      usageStatus !== 'complete' ||
      !nonnegative(totalPromptTokens) ||
      !nonnegative(totalCompletionTokens)
    )
      continue;
    inputUnits += sampleUnits(totalPromptTokens);
    outputUnits += sampleUnits(totalCompletionTokens);
    count++;
  }
  return { completed: profiles.length, count, inputUnits, outputUnits };
}

function finishEconomy(
  {
    completed,
    count,
    inputUnits,
    outputUnits,
  }: ReturnType<typeof tallyEconomy>,
  pricing?: { inputPerToken: number; outputPerToken: number },
): { economy: number | 'free' | null; economyCount: number } {
  if (!pricing || !completed) return { economy: null, economyCount: 0 };
  const { inputPerToken, outputPerToken } = pricing;
  if (inputPerToken === 0 && outputPerToken === 0)
    return { economy: 'free', economyCount: completed };
  if (!count) return { economy: null, economyCount: 0 };

  const estimatedSpend =
    valueFromUnits(inputUnits) * inputPerToken +
    valueFromUnits(outputUnits) * outputPerToken;
  return {
    economy: estimatedSpend === 0 ? 'free' : ratio(count, estimatedSpend),
    economyCount: count,
  };
}

function collectModelTally(items: Result[], configured?: ModelMetadata) {
  const startTimes = items
    .map(({ profiling }) => profiling.startTime)
    .filter(nonnegative);
  const performanceReference = configured?.reference?.performance;
  const profiles = items.map(({ attempts }) =>
    attempts.map((attempt) => attempt.profiling),
  );
  const completedProfiles = items.flatMap(({ attempts }) => {
    const final = attempts.at(-1);
    return final && final.output.type !== 'ERROR' ? [final.profiling] : [];
  });
  const usage = countBy(profiles, (attempts) =>
    completeUsage(attempts)
      ? 'complete'
      : attempts.some((profile) => profile.usageStatus !== 'missing')
        ? 'partial'
        : 'missing',
  );
  return {
    modelId: items[0]?.input.model,
    snapshotIds: items.flatMap(({ profiling }) => profiling.snapshotIds ?? []),
    firstStart: startTimes.length
      ? Math.min(...startTimes)
      : Number.POSITIVE_INFINITY,
    lastStart: startTimes.length
      ? Math.max(...startTimes)
      : Number.NEGATIVE_INFINITY,
    count: items.length,
    passed: items.filter(({ output }) => output.correct).length,
    errors: items.filter(({ output }) => output.type === 'ERROR').length,
    economy: tallyEconomy(completedProfiles),
    duration: tallyMetric(
      completedProfiles.map(({ durationMs }) => durationMs),
    ),
    inputTokens: tallyMetric(
      profiles.map((attempts) => sumKnown(attempts, 'totalPromptTokens')),
    ),
    outputTokens: tallyMetric(
      profiles.map((attempts) => sumKnown(attempts, 'totalCompletionTokens')),
    ),
    totalTokens: tallyMetric(
      profiles.map((attempts) => sumKnown(attempts, 'totalTokens')),
    ),
    performance: tallyMetric(
      completedProfiles.map(
        ({ durationMs, usageStatus, calls, totalCompletionTokens }) => {
          if (
            !performanceReference ||
            !('outputTokensPerSecond' in performanceReference) ||
            usageStatus !== 'complete' ||
            !nonnegative(calls) ||
            !nonnegative(totalCompletionTokens)
          ) {
            return durationMs;
          }
          return Math.min(
            durationMs,
            calls * performanceReference.timeToFirstTokenMs +
              (totalCompletionTokens /
                performanceReference.outputTokensPerSecond) *
                1000,
          );
        },
      ),
    ),
    usage: {
      complete: usage.complete ?? 0,
      partial: usage.partial ?? 0,
      missing: usage.missing ?? 0,
    },
  };
}

function combineModelTallies(
  a: ReturnType<typeof collectModelTally>,
  b: ReturnType<typeof collectModelTally>,
): ReturnType<typeof collectModelTally> {
  return {
    modelId: a.modelId ?? b.modelId,
    snapshotIds: [...a.snapshotIds, ...b.snapshotIds],
    firstStart: Math.min(a.firstStart, b.firstStart),
    lastStart: Math.max(a.lastStart, b.lastStart),
    count: a.count + b.count,
    passed: a.passed + b.passed,
    errors: a.errors + b.errors,
    economy: {
      completed: a.economy.completed + b.economy.completed,
      count: a.economy.count + b.economy.count,
      inputUnits: a.economy.inputUnits + b.economy.inputUnits,
      outputUnits: a.economy.outputUnits + b.economy.outputUnits,
    },
    duration: combineMetric(a.duration, b.duration),
    inputTokens: combineMetric(a.inputTokens, b.inputTokens),
    outputTokens: combineMetric(a.outputTokens, b.outputTokens),
    totalTokens: combineMetric(a.totalTokens, b.totalTokens),
    performance: combineMetric(a.performance, b.performance),
    usage: {
      complete: a.usage.complete + b.usage.complete,
      partial: a.usage.partial + b.usage.partial,
      missing: a.usage.missing + b.usage.missing,
    },
  };
}

type SummaryScope = { testcaseCount: number; results: Result[] };
type SummaryConfig = { models: string[]; meta?: ReportMeta };

function collectTallies({
  models,
  testcaseCount,
  results,
  meta,
}: SummaryConfig & SummaryScope) {
  const byModel = new Map<string, Result[]>();
  for (const result of results) {
    const name = result.input.displayName;
    const items = byModel.get(name);
    if (items) items.push(result);
    else byModel.set(name, [result]);
  }
  return {
    testcaseCount,
    count: results.length,
    correct: results.filter(({ output }) => output.correct).length,
    errors: results.filter(({ output }) => output.type === 'ERROR').length,
    models: models.map((model) =>
      collectModelTally(byModel.get(model) ?? [], meta?.models?.[model]),
    ),
  };
}

function finishSummary(
  { models: modelNames, meta }: SummaryConfig,
  tally: ReturnType<typeof collectTallies>,
) {
  const { testcaseCount, count, correct, errors } = tally;
  const models = modelNames.map((model, index) => {
    const stats = tally.models[index];
    const configured = meta?.models?.[model];
    const reference = configured?.reference;
    const family = configured?.displayFamily ?? 'Other';
    const style = meta?.families?.[family] ?? meta?.families?.Other;
    const performanceMs = finishMetric(stats.performance);
    const performance = {
      count: performanceMs.count,
      average:
        performanceMs.average === null ? null : performanceMs.average / 1000,
      total: performanceMs.total / 1000,
    };
    return {
      model,
      modelId: configured?.name ?? stats.modelId,
      snapshotIds: [...new Set(stats.snapshotIds)].sort(),
      startTimeRange: Number.isFinite(stats.firstStart)
        ? [stats.firstStart, stats.lastStart]
        : null,
      family,
      color: style?.color ?? '#94a3b8',
      ...(style?.logo ? { icon: style.logo } : {}),
      ...(reference ? { reference } : {}),
      total: testcaseCount,
      count: stats.count,
      missing: Math.max(testcaseCount - stats.count, 0),
      passed: stats.passed,
      errors: stats.errors,
      accuracy: stats.count ? (stats.passed / stats.count) * 100 : null,
      duration: finishMetric(stats.duration),
      inputTokens: finishMetric(stats.inputTokens),
      outputTokens: finishMetric(stats.outputTokens),
      totalTokens: finishMetric(stats.totalTokens),
      performance,
      ...finishEconomy(stats.economy, reference?.pricing),
      casesPerMinute: ratio(60_000, performanceMs.average),
      usage: stats.usage,
    };
  });
  const total = modelNames.length * testcaseCount;
  return {
    total,
    count,
    missing: Math.max(total - count, 0),
    correct,
    errors,
    accuracy: count ? (correct / count) * 100 : null,
    models,
  };
}

export function calculateSummary(input: SummaryConfig & SummaryScope) {
  return finishSummary(input, collectTallies(input));
}

export function calculatePlatformSummaries(
  config: SummaryConfig,
  scopes: Record<Platform, SummaryScope>,
) {
  const web = collectTallies({ ...config, ...scopes.web });
  const mobile = collectTallies({ ...config, ...scopes.mobile });
  return {
    summaries: finishSummary(config, {
      testcaseCount: web.testcaseCount + mobile.testcaseCount,
      count: web.count + mobile.count,
      correct: web.correct + mobile.correct,
      errors: web.errors + mobile.errors,
      models: web.models.map((model, index) =>
        combineModelTallies(model, mobile.models[index]),
      ),
    }),
    platforms: {
      web: finishSummary(config, web),
      mobile: finishSummary(config, mobile),
    },
  };
}
