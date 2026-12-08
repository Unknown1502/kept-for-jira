/**
 * Seeded Monte Carlo over weekly throughput. Pure and deterministic for a given seed: the same
 * inputs always replay to the same percentiles, which is what makes a forecast explainable.
 */

/** mulberry32: small, fast, well-distributed 32-bit PRNG. Not cryptographic, and need not be. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Nearest-rank percentile over an ascending sample: `ceil(p/100 * n)`-th smallest value. */
export function percentileNearestRank(sortedAscending: readonly number[], percent: number): number {
  if (sortedAscending.length === 0) {
    throw new RangeError('Cannot take a percentile of an empty sample.');
  }
  if (!(percent > 0 && percent <= 100)) {
    throw new RangeError('Percentile must be in (0, 100].');
  }
  const rank = Math.ceil((percent / 100) * sortedAscending.length);
  return sortedAscending[Math.min(sortedAscending.length, Math.max(1, rank)) - 1] as number;
}

export interface SimulationInput {
  /** Open work items still to finish. */
  readonly remainingItems: number;
  /** Observed completed-per-week samples. Sampled uniformly with replacement. */
  readonly weeklySamples: readonly number[];
  readonly draws: number;
  /** A draw that has not finished after this many weeks is reported at the cap, never dropped. */
  readonly maxWeeks: number;
  readonly rng: () => number;
}

export interface SimulationResult {
  /** Completion time of each draw in days from today, ascending. */
  readonly days: readonly number[];
  readonly cappedDraws: number;
}

function requirePositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
}

/**
 * Each draw repeatedly samples a week's throughput until the remaining items are done. The final,
 * partial week is prorated (`ceil(7 * remaining / throughput)` days) so a one-item task is not
 * rounded up to a whole week.
 */
export function simulateCompletionDays(input: SimulationInput): SimulationResult {
  requirePositiveInteger('remainingItems', input.remainingItems);
  requirePositiveInteger('draws', input.draws);
  requirePositiveInteger('maxWeeks', input.maxWeeks);
  if (input.weeklySamples.length === 0) {
    throw new RangeError('weeklySamples must not be empty.');
  }
  if (input.weeklySamples.some((s) => !Number.isInteger(s) || s < 0)) {
    throw new RangeError('weeklySamples must be non-negative integers.');
  }

  const { weeklySamples, rng, maxWeeks } = input;
  const days: number[] = [];
  let cappedDraws = 0;

  for (let draw = 0; draw < input.draws; draw++) {
    let remaining = input.remainingItems;
    let weeks = 0;
    for (;;) {
      const sample = weeklySamples[Math.floor(rng() * weeklySamples.length)] as number;
      if (sample >= remaining) {
        // sample >= remaining >= 1, so sample > 0 and the division is safe.
        days.push(weeks * 7 + Math.ceil((7 * remaining) / sample));
        break;
      }
      remaining -= sample;
      weeks += 1;
      if (weeks >= maxWeeks) {
        days.push(maxWeeks * 7);
        cappedDraws += 1;
        break;
      }
    }
  }

  days.sort((a, b) => a - b);
  return { days, cappedDraws };
}
