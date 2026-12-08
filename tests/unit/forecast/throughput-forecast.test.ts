import { describe, expect, it } from 'vitest';

import { DEFAULT_FORECAST_CONFIG } from '../../../src/domain/forecast/forecast.types';
import {
  forecastByThroughput,
  selectUsableSamples,
} from '../../../src/domain/forecast/throughput-forecast';
import { addDays } from '../../../src/domain/shared/dates';
import { dateOnly, throughput } from '../../helpers/builders';

const config = DEFAULT_FORECAST_CONFIG;

describe('selectUsableSamples: the four-week minimum', () => {
  it('returns null without any history', () => {
    expect(selectUsableSamples(null, config)).toBeNull();
  });

  it('requires at least four usable weeks', () => {
    expect(selectUsableSamples(throughput([3, 4, 5]), config)).toBeNull();
    expect(selectUsableSamples(throughput([3, 4, 5, 6]), config)).toEqual([3, 4, 5, 6]);
  });

  it('does not count weeks with no usable data (null)', () => {
    expect(selectUsableSamples(throughput([null, null, 3, 4, 5, 6, null, null]), config)).toEqual([
      3, 4, 5, 6,
    ]);
    expect(
      selectUsableSamples(throughput([null, null, null, null, null, 1, 2, 3]), config),
    ).toBeNull();
  });

  it('counts a genuine zero week as usable, but not a history that is all zeros', () => {
    expect(selectUsableSamples(throughput([0, 2, 0, 3]), config)).toEqual([0, 2, 0, 3]);
    expect(selectUsableSamples(throughput([0, 0, 0, 0, 0, 0]), config)).toBeNull();
  });

  it('uses only the most recent eight weekly slots', () => {
    const history = throughput([100, 100, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(selectUsableSamples(history, config)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('rejects malformed samples (negative / non-integer / NaN) rather than simulating on them', () => {
    expect(selectUsableSamples(throughput([3, 4, -1, 6]), config)).toBeNull();
    expect(selectUsableSamples(throughput([3, 4, 2.5, 6]), config)).toBeNull();
    expect(selectUsableSamples(throughput([3, 4, Number.NaN, 6]), config)).toBeNull();
  });
});

describe('forecastByThroughput', () => {
  const today = dateOnly('2026-06-01');

  it('is unavailable (null) when history is insufficient', () => {
    expect(
      forecastByThroughput({ remainingItems: 5, history: throughput([2, 2, 2]), today, config }),
    ).toBeNull();
  });

  it('produces P50/P85 dates and a reproducible summary', () => {
    const result = forecastByThroughput({
      remainingItems: 3,
      history: throughput([1, 1, 1, 1, 1, 1, 1, 1]),
      today,
      config: { ...config, seed: 1 },
    });
    expect(result).not.toBeNull();
    // Constant 1/week, 3 items: two full weeks + the last item in week three = 14 + 7 = 21 days.
    expect(result?.p50).toBe(addDays(today, 21));
    expect(result?.p85).toBe(addDays(today, 21));
    expect(result?.summary).toMatchObject({
      draws: 2000,
      seed: 1,
      remainingItems: 3,
      usableWeeks: 8,
      p50Days: 21,
      p85Days: 21,
      cappedDraws: 0,
    });
  });

  it('P85 is never earlier than P50', () => {
    const result = forecastByThroughput({
      remainingItems: 40,
      history: throughput([2, 9, 4, 1, 7, 3, 5, 6]),
      today,
      config: { ...config, seed: 99 },
    });
    expect(result).not.toBeNull();
    expect(result!.p85 >= result!.p50).toBe(true);
  });

  it('derives a stable seed from the simulation inputs: same inputs, same answer', () => {
    const args = {
      remainingItems: 25,
      history: throughput([2, 9, 4, 1, 7, 3, 5, 6]),
      config,
    };
    const a = forecastByThroughput({ ...args, today });
    const b = forecastByThroughput({ ...args, today });
    expect(a).toEqual(b);
  });

  it('does not let the passage of days change the simulated duration (seed ignores today)', () => {
    const args = {
      remainingItems: 25,
      history: throughput([2, 9, 4, 1, 7, 3, 5, 6]),
      config,
    };
    const a = forecastByThroughput({ ...args, today });
    const b = forecastByThroughput({ ...args, today: dateOnly('2026-06-09') });
    expect(a?.summary.seed).toBe(b?.summary.seed);
    expect(a?.summary.p50Days).toBe(b?.summary.p50Days);
    expect(a?.summary.p85Days).toBe(b?.summary.p85Days);
  });

  it('changes the seed when the simulation inputs change', () => {
    const history = throughput([2, 9, 4, 1, 7, 3, 5, 6]);
    const a = forecastByThroughput({ remainingItems: 25, history, today, config });
    const b = forecastByThroughput({ remainingItems: 26, history, today, config });
    expect(a?.summary.seed).not.toBe(b?.summary.seed);
  });

  it('rejects a non-positive remaining count (a programmer error, not data)', () => {
    expect(() =>
      forecastByThroughput({ remainingItems: 0, history: throughput([1, 1, 1, 1]), today, config }),
    ).toThrow(RangeError);
  });
});
