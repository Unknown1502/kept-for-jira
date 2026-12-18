import { describe, expect, it } from 'vitest';

import type { ForecastDriftView } from '../../../src/application/forecast-drift';
import {
  changeText,
  driftStats,
  driftTone,
  riskChangeText,
  trendGeometry,
} from '../../../src/frontend/forecast-drift-view';
import { dateOnly } from '../../helpers/builders';

const series = (rows: [string, string][]): ForecastDriftView['series'] =>
  rows.map(([e, f]) => ({ evaluatedOn: dateOnly(e), forecastDate: dateOnly(f) }));

describe('trendGeometry', () => {
  it('draws nothing for fewer than two forecasts', () => {
    expect(trendGeometry({ series: [], contractDate: dateOnly('2027-01-31') })).toBeNull();
    expect(
      trendGeometry({
        series: series([['2026-12-01', '2027-01-15']]),
        contractDate: dateOnly('2027-01-31'),
      }),
    ).toBeNull();
  });

  it('draws a later forecast higher, evenly spaced, with the contract date inside the range', () => {
    const g = trendGeometry({
      series: series([
        ['2026-12-01', '2027-01-15'],
        ['2026-12-05', '2027-01-25'],
        ['2026-12-09', '2027-02-10'],
      ]),
      contractDate: dateOnly('2027-01-31'),
    });
    expect(g).not.toBeNull();
    if (g === null) return;
    const [a, b, c] = g.points;
    expect(a && b && c).toBeTruthy();
    if (a === undefined || b === undefined || c === undefined) return;
    expect(b.x - a.x).toBeCloseTo(c.x - b.x);
    expect(c.y).toBeLessThan(b.y);
    expect(b.y).toBeLessThan(a.y);
    expect(g.contractY).not.toBeNull();
    expect(g.contractY as number).toBeLessThan(a.y);
    expect(g.contractY as number).toBeGreaterThan(c.y);
    for (const p of g.points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(g.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(g.height);
    }
  });

  it('keeps the contract date on the chart even when every forecast is earlier', () => {
    const g = trendGeometry({
      series: series([
        ['2026-12-01', '2027-01-05'],
        ['2026-12-02', '2027-01-06'],
      ]),
      contractDate: dateOnly('2027-03-01'),
    });
    expect(g?.contractY).toBe(g?.top.y);
  });

  it('every point has a text label that carries both dates', () => {
    const g = trendGeometry({
      series: series([
        ['2026-12-01', '2027-01-15'],
        ['2026-12-05', '2027-01-25'],
      ]),
      contractDate: dateOnly('2027-01-31'),
    });
    expect(g?.points[0]?.label).toContain('forecast');
    expect(g?.points[0]?.label).toContain('Dec');
  });

  it('a flat forecast does not divide by zero', () => {
    const g = trendGeometry({
      series: series([
        ['2026-12-01', '2027-01-31'],
        ['2026-12-02', '2027-01-31'],
      ]),
      contractDate: dateOnly('2027-01-31'),
    });
    expect(g?.points.every((p) => Number.isFinite(p.y))).toBe(true);
  });
});

describe('wording', () => {
  it('describes a revision with direction and both dates', () => {
    const t = changeText({
      atDay: dateOnly('2026-12-05'),
      from: dateOnly('2027-01-15'),
      to: dateOnly('2027-01-20'),
      days: 5,
      kind: 'REVISED',
    });
    expect(t).toContain('revised later by 5 days');
    expect(t).toContain('→');
  });

  it('says a follows-today move is not a revision', () => {
    const t = changeText({
      atDay: dateOnly('2026-12-05'),
      from: dateOnly('2026-12-04'),
      to: dateOnly('2026-12-05'),
      days: 1,
      kind: 'OVERDUE_SLIDE',
    });
    expect(t).toContain('follows today');
    expect(t).toContain('1 day');
  });

  it('formats a risk change with labels', () => {
    const t = riskChangeText({
      atDay: dateOnly('2026-12-05'),
      from: 'ON_TRACK',
      to: 'WATCH',
      fromLabel: 'On track',
      toLabel: 'Watch',
    });
    expect(t).toContain('On track');
    expect(t).toContain('Watch');
  });

  it('tone words: unknown without history, attention only when drifted later', () => {
    expect(driftTone({ state: 'NO_HISTORY', netDays: null }).tone).toBe('unknown');
    expect(driftTone({ state: 'BASELINE_ONLY', netDays: null }).tone).toBe('unknown');
    expect(driftTone({ state: 'TRACKED', netDays: 0 }).label).toBe('No net drift');
    expect(driftTone({ state: 'TRACKED', netDays: 3 })).toEqual({
      tone: 'attention',
      label: 'Drifted 3 days later',
    });
    expect(driftTone({ state: 'TRACKED', netDays: -1 }).label).toBe('Pulled in 1 day');
  });

  it('keeps runs, revisions and risk changes as separate numbers', () => {
    const stats = driftStats({
      evaluationRuns: 9,
      revisions: 2,
      riskChanges: [{}],
      slides: 0,
    } as unknown as ForecastDriftView);
    expect(stats.map((s) => `${s.label}=${s.value}`)).toEqual([
      'Evaluation runs=9',
      'Forecast revisions=2',
      'Risk-state changes=1',
    ]);
  });
});
