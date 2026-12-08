import { addDays } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import { canonicalJson, sha256Hex } from '../shared/hash';
import type { ForecastConfig, SimulationSummary, ThroughputHistory } from './forecast.types';
import { createRng, percentileNearestRank, simulateCompletionDays } from './monte-carlo';

/**
 * Picks the weekly samples the simulation may use, or `null` when the throughput method is not
 * allowed. The four-week minimum exists so we never present a probability we cannot support.
 *
 * `null` weeks (no usable data) are skipped, not treated as zero. A malformed sample (negative,
 * fractional, NaN) disables the method instead of being quietly dropped, because dropping it would
 * bias the forecast in a direction we cannot see.
 */
export function selectUsableSamples(
  history: ThroughputHistory | null,
  config: ForecastConfig,
): readonly number[] | null {
  if (history === null) return null;
  const window = history.weeklyCompleted.slice(-config.maxThroughputWeeks);
  const usable: number[] = [];
  for (const week of window) {
    if (week === null) continue;
    if (!Number.isInteger(week) || week < 0) return null;
    usable.push(week);
  }
  if (usable.length < config.minThroughputWeeks) return null;
  if (!usable.some((n) => n > 0)) return null; // nothing ever completes: no honest forecast
  return usable;
}

export interface ThroughputForecast {
  readonly p50: DateOnly;
  readonly p85: DateOnly;
  readonly summary: SimulationSummary;
}

export interface ThroughputForecastInput {
  readonly remainingItems: number;
  readonly history: ThroughputHistory | null;
  readonly today: DateOnly;
  readonly config: ForecastConfig;
}

/**
 * The seed is a pure function of the simulation inputs (and deliberately NOT of today's date), so
 * identical inputs replay identically and a forecast does not wobble from one day to the next
 * through random noise alone. The seed is recorded in the summary for exact replay.
 */
function deriveSeed(
  remainingItems: number,
  samples: readonly number[],
  config: ForecastConfig,
): number {
  const digest = sha256Hex(
    canonicalJson({
      remainingItems,
      samples,
      draws: config.monteCarloDraws,
      maxWeeks: config.maxSimulatedWeeks,
    }),
  );
  return Number.parseInt(digest.slice(0, 8), 16) >>> 0;
}

export function forecastByThroughput(input: ThroughputForecastInput): ThroughputForecast | null {
  if (!Number.isInteger(input.remainingItems) || input.remainingItems < 1) {
    throw new RangeError('remainingItems must be a positive integer.');
  }
  const samples = selectUsableSamples(input.history, input.config);
  if (samples === null) return null;

  const { config } = input;
  const seed = config.seed ?? deriveSeed(input.remainingItems, samples, config);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    throw new RangeError('seed must be an unsigned 32-bit integer.');
  }

  const { days, cappedDraws } = simulateCompletionDays({
    remainingItems: input.remainingItems,
    weeklySamples: samples,
    draws: config.monteCarloDraws,
    maxWeeks: config.maxSimulatedWeeks,
    rng: createRng(seed),
  });
  const p50Days = percentileNearestRank(days, 50);
  const p85Days = percentileNearestRank(days, 85);

  return {
    p50: addDays(input.today, p50Days),
    p85: addDays(input.today, p85Days),
    summary: {
      draws: config.monteCarloDraws,
      seed,
      remainingItems: input.remainingItems,
      usableWeeks: samples.length,
      p50Days,
      p85Days,
      cappedDraws,
    },
  };
}
