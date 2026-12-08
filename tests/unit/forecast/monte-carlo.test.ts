import { describe, expect, it } from 'vitest';

import {
  createRng,
  percentileNearestRank,
  simulateCompletionDays,
} from '../../../src/domain/forecast/monte-carlo';

describe('createRng (seeded, deterministic)', () => {
  it('produces the same sequence for the same seed', () => {
    const a = createRng(12345);
    const b = createRng(12345);
    const seqA = Array.from({ length: 8 }, () => a());
    const seqB = Array.from({ length: 8 }, () => b());
    expect(seqA).toEqual(seqB);
  });

  it('produces different sequences for different seeds', () => {
    const a = createRng(1);
    const b = createRng(2);
    expect(Array.from({ length: 5 }, () => a())).not.toEqual(Array.from({ length: 5 }, () => b()));
  });

  it('stays within [0, 1)', () => {
    const rng = createRng(99);
    for (let i = 0; i < 10_000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('is roughly uniform (sanity check, seeded so never flaky)', () => {
    const rng = createRng(2026);
    let below = 0;
    const n = 20_000;
    for (let i = 0; i < n; i++) if (rng() < 0.5) below++;
    expect(below / n).toBeGreaterThan(0.48);
    expect(below / n).toBeLessThan(0.52);
  });
});

describe('percentileNearestRank', () => {
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('uses the nearest-rank definition', () => {
    expect(percentileNearestRank(ten, 50)).toBe(5); // ceil(0.50 * 10) = rank 5
    expect(percentileNearestRank(ten, 85)).toBe(9); // ceil(0.85 * 10) = rank 9
    expect(percentileNearestRank(ten, 100)).toBe(10);
    expect(percentileNearestRank(ten, 1)).toBe(1);
  });

  it('handles a single observation', () => {
    expect(percentileNearestRank([42], 50)).toBe(42);
    expect(percentileNearestRank([42], 85)).toBe(42);
  });

  it('rejects an empty sample and out-of-range percentiles', () => {
    expect(() => percentileNearestRank([], 50)).toThrow(RangeError);
    expect(() => percentileNearestRank(ten, 0)).toThrow(RangeError);
    expect(() => percentileNearestRank(ten, 101)).toThrow(RangeError);
  });
});

describe('simulateCompletionDays', () => {
  const base = { draws: 2000, maxWeeks: 520 };

  it('is exact when throughput is constant', () => {
    // 1 item at 5/week finishes within the first week: ceil(7 * 1/5) = 2 days.
    const one = simulateCompletionDays({
      ...base,
      remainingItems: 1,
      weeklySamples: [5],
      rng: createRng(1),
    });
    expect(new Set(one.days)).toEqual(new Set([2]));
    // 10 items at 5/week: one full week (7d) + 5 items in week two = 7 + 7 = 14 days.
    const ten = simulateCompletionDays({
      ...base,
      remainingItems: 10,
      weeklySamples: [5],
      rng: createRng(1),
    });
    expect(new Set(ten.days)).toEqual(new Set([14]));
  });

  it('returns exactly `draws` results, sorted ascending', () => {
    const r = simulateCompletionDays({
      ...base,
      remainingItems: 20,
      weeklySamples: [2, 4, 6, 3],
      rng: createRng(7),
    });
    expect(r.days).toHaveLength(2000);
    expect([...r.days].sort((a, b) => a - b)).toEqual(r.days);
    expect(r.cappedDraws).toBe(0);
  });

  it('is fully deterministic for a given seed', () => {
    const run = (seed: number) =>
      simulateCompletionDays({
        ...base,
        remainingItems: 30,
        weeklySamples: [1, 3, 5, 8],
        rng: createRng(seed),
      });
    expect(run(11)).toEqual(run(11));
    expect(run(11).days).not.toEqual(run(12).days);
  });

  it('samples weeks with replacement, uniformly (seeded distribution check)', () => {
    // 10 items; samples [1, 10]. A draw of 10 finishes in the first week (7 days).
    const r = simulateCompletionDays({
      ...base,
      remainingItems: 10,
      weeklySamples: [1, 10],
      rng: createRng(5),
    });
    const sevenDay = r.days.filter((d) => d === 7).length / r.days.length;
    expect(sevenDay).toBeGreaterThan(0.45);
    expect(sevenDay).toBeLessThan(0.55);
  });

  it('keeps going through zero-throughput weeks (holidays are real samples)', () => {
    // 3 items; samples [0, 3]: finish in week 1 (7d) or after one empty week (7 + 7 = 14d).
    const r = simulateCompletionDays({
      ...base,
      remainingItems: 3,
      weeklySamples: [0, 3],
      rng: createRng(3),
    });
    const outcomes = new Set(r.days);
    expect(outcomes.has(7)).toBe(true);
    expect(outcomes.has(14)).toBe(true);
    expect([...outcomes].every((d) => d % 7 === 0)).toBe(true);
  });

  it('reports draws that hit the cap at the cap instead of dropping them', () => {
    const r = simulateCompletionDays({
      draws: 50,
      maxWeeks: 10,
      remainingItems: 5,
      weeklySamples: [0],
      rng: createRng(1),
    });
    expect(r.cappedDraws).toBe(50);
    expect(new Set(r.days)).toEqual(new Set([70]));
  });

  it('rejects invalid inputs', () => {
    const ok = { ...base, remainingItems: 5, weeklySamples: [1], rng: createRng(1) };
    expect(() => simulateCompletionDays({ ...ok, remainingItems: 0 })).toThrow(RangeError);
    expect(() => simulateCompletionDays({ ...ok, draws: 0 })).toThrow(RangeError);
    expect(() => simulateCompletionDays({ ...ok, weeklySamples: [] })).toThrow(RangeError);
    expect(() => simulateCompletionDays({ ...ok, weeklySamples: [-1] })).toThrow(RangeError);
    expect(() => simulateCompletionDays({ ...ok, maxWeeks: 0 })).toThrow(RangeError);
  });
});
