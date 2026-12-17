import { describe, expect, it } from 'vitest';

import {
  fullDelta,
  fullDeltaLabels,
  LABEL_WIDTHS,
  labelLayouts,
  miniDelta,
} from '../../../src/application/presentation/delta';
import type { DeltaGeometry, DeltaInput } from '../../../src/application/presentation/delta';
import { labelPieces, monthHeader, trackPieces } from '../../../src/frontend/delta-view';
import type { LabelPiece, TrackPiece } from '../../../src/frontend/delta-view';
import { dateOnly } from '../../helpers/builders';

const TODAY = dateOnly('2026-12-16');
const base: DeltaInput = {
  status: 'ON_TRACK',
  dueDate: dateOnly('2027-01-31'),
  forecastDate: dateOnly('2027-01-15'),
  previousForecastDate: null,
  deliveredOn: null,
  today: TODAY,
  thresholdDate: null,
};

const widthOf = (pieces: readonly (TrackPiece | LabelPiece)[]): number =>
  pieces.reduce((sum, p) => sum + ('widthPct' in p ? p.widthPct : 0), 0);

/** Where each marker sits: the width of every piece before it. */
function markerPositions(pieces: readonly TrackPiece[]): Record<string, number> {
  const out: Record<string, number> = {};
  let at = 0;
  for (const p of pieces) {
    if (p.kind === 'marker') out[p.marker] = Math.round(at * 100) / 100;
    else if (p.kind !== 'tick') at += p.widthPct;
  }
  return out;
}

describe('calendar ticks on the full delta', () => {
  it('draws one tick per real month start, off by default and never moving the widths', () => {
    const g = fullDelta(base);
    const plain = trackPieces(g);
    const ticked = trackPieces(g, { ticks: true });
    expect(plain.some((p) => p.kind === 'tick')).toBe(false);
    expect(ticked.filter((p) => p.kind === 'tick')).toHaveLength(g.axis.months.length);
    expect(widthOf(ticked)).toBeCloseTo(100, 6);
    expect(markerPositions(ticked)).toEqual(markerPositions(plain));
  });

  it('puts each tick where the month starts', () => {
    const g = fullDelta(base);
    let at = 0;
    const seen: number[] = [];
    for (const p of trackPieces(g, { ticks: true })) {
      if (p.kind === 'tick') seen.push(Math.round(at * 100) / 100);
      else if (p.kind !== 'marker') at += p.widthPct;
    }
    expect(seen).toEqual(g.axis.months.map((m) => Math.round(m.pct * 100) / 100));
  });
});

describe('track pieces (Box/Inline percentage widths, no absolute positioning)', () => {
  it('positive slack: line, bar from forecast to promise, line; widths sum to exactly 100', () => {
    const g = fullDelta(base);
    const pieces = trackPieces(g);
    expect(widthOf(pieces)).toBeCloseTo(100, 6);
    const bar = pieces.find((p) => p.kind === 'bar');
    expect(bar?.kind === 'bar' && bar.token).toBe('color.icon.success');
    const at = markerPositions(pieces);
    const stake = g.markers.find((m) => m.kind === 'stake');
    const forecast = g.markers.find((m) => m.kind === 'forecast');
    expect(at['stake']).toBeCloseTo(stake?.pct ?? -1, 1);
    expect(at['forecast']).toBeCloseTo(forecast?.pct ?? -1, 1);
    // The forecast is before the promise, so it sits to its left.
    expect(at['forecast'] ?? 0).toBeLessThan(at['stake'] ?? 0);
  });

  it('negative slack: the forecast marker sits right of the promise, in the risk colour', () => {
    const late = { ...base, status: 'AT_RISK' as const, forecastDate: dateOnly('2027-02-12') };
    const pieces = trackPieces(fullDelta(late));
    const at = markerPositions(pieces);
    expect(at['forecast'] ?? 0).toBeGreaterThan(at['stake'] ?? 0);
    const bar = pieces.find((p) => p.kind === 'bar');
    expect(bar?.kind === 'bar' && bar.token).toBe('color.icon.warning');
  });

  it('zero slack: no bar, the promise and forecast markers share one position', () => {
    const onDay = { ...base, forecastDate: base.dueDate };
    const pieces = trackPieces(fullDelta(onDay));
    expect(pieces.some((p) => p.kind === 'bar')).toBe(false);
    const at = markerPositions(pieces);
    expect(at['forecast']).toBe(at['stake']);
    expect(widthOf(pieces)).toBeCloseTo(100, 6);
  });

  it('unknown: no forecast marker and no bar, so nothing implies a comparison', () => {
    const unknown = { ...base, status: 'UNKNOWN' as const };
    const pieces = trackPieces(fullDelta(unknown));
    expect(pieces.some((p) => p.kind === 'bar')).toBe(false);
    expect(pieces.some((p) => p.kind === 'marker' && p.marker === 'forecast')).toBe(false);
  });

  it('unplanned: a dashed neutral bar, never a solid slack bar', () => {
    const unplanned = { ...base, status: 'UNPLANNED' as const, forecastDate: null };
    const bar = trackPieces(fullDelta(unplanned)).find((p) => p.kind === 'bar');
    expect(bar?.kind === 'bar' && bar.dashed).toBe(true);
  });

  it('extreme values are clamped to the track: nothing below 0 or past 100', () => {
    const wild: DeltaGeometry = {
      axis: fullDelta(base).axis,
      markers: [
        { kind: 'stake', date: base.dueDate, pct: -40, clamped: null },
        { kind: 'forecast', date: base.dueDate, pct: 400, clamped: null },
        { kind: 'today', date: TODAY, pct: Number.NaN, clamped: null },
      ],
      bar: { fromPct: -40, toPct: 400, token: 'color.icon.danger', dashed: false },
    };
    const pieces = trackPieces(wild);
    for (const p of pieces) if ('widthPct' in p) expect(p.widthPct).toBeGreaterThanOrEqual(0);
    expect(widthOf(pieces)).toBeCloseTo(100, 6);
    const at = markerPositions(pieces);
    expect(at['stake']).toBe(0);
    expect(at['forecast']).toBe(100);
  });

  it('a mini delta beyond its 30-day scale keeps its clamp flag for the edge cue', () => {
    const far = { ...base, forecastDate: dateOnly('2026-11-01') };
    const pieces = trackPieces(miniDelta(far));
    const forecast = pieces.find((p) => p.kind === 'marker' && p.marker === 'forecast');
    expect(forecast?.kind === 'marker' && forecast.clamped).toBe('before');
  });
});

describe('label rows at 300 / 600 / 900 px never leave the component', () => {
  const cases: readonly [string, DeltaInput][] = [
    ['on track', base],
    [
      'late with a previous forecast',
      {
        ...base,
        status: 'AT_RISK',
        forecastDate: dateOnly('2027-02-12'),
        previousForecastDate: dateOnly('2027-01-15'),
      },
    ],
    ['extreme lateness', { ...base, status: 'AT_RISK', forecastDate: dateOnly('2028-06-30') }],
    ['breached, no forecast', { ...base, status: 'BREACHED', forecastDate: null }],
  ];

  for (const [name, input] of cases) {
    for (const width of Object.keys(LABEL_WIDTHS) as (keyof typeof LABEL_WIDTHS)[]) {
      it(`${name} at ${String(LABEL_WIDTHS[width])} px`, () => {
        const g = fullDelta(input);
        const rows = labelLayouts(fullDeltaLabels(input, g, null, ''))[width];
        for (const row of [rows.above, rows.below]) {
          const pieces = labelPieces(row);
          expect(widthOf(pieces)).toBeLessThanOrEqual(100 + 1e-6);
          let at = 0;
          for (const p of pieces) {
            expect(p.widthPct).toBeGreaterThanOrEqual(0);
            at += p.widthPct;
            if (p.kind === 'label') expect(at).toBeLessThanOrEqual(100 + 1e-6);
          }
          // Every placed label is rendered, in left-to-right order.
          expect(pieces.filter((p) => p.kind === 'label').map((p) => p.text)).toEqual(
            row.map((l) => l.text),
          );
        }
      });
    }
  }

  it('overlapping or out-of-range input is repaired rather than overflowing', () => {
    const pieces = labelPieces([
      { id: 'a', text: 'Promised Jan 31, 2027', leftPct: 80, widthPct: 40 },
      { id: 'b', text: 'Forecast', leftPct: 10, widthPct: 30 },
      { id: 'c', text: 'Today', leftPct: 20, widthPct: 10 },
    ]);
    expect(widthOf(pieces)).toBeLessThanOrEqual(100 + 1e-6);
    expect(pieces.filter((p) => p.kind === 'label').map((p) => p.text)).toEqual([
      'Forecast',
      'Today',
      'Promised Jan 31, 2027',
    ]);
  });
});

describe('month header over the shared ledger calendar', () => {
  const tick = (label: string, pct: number) => ({ label, pct });

  it('lays each month out from its tick to the next one, summing to the track', () => {
    const pieces = monthHeader([tick('Dec 2026', 0), tick('Jan 2027', 40), tick('Feb', 80)]);
    expect(pieces.map((p) => [p.kind, p.kind === 'label' ? p.text : '', p.widthPct])).toEqual([
      ['label', 'Dec 2026', 40],
      ['label', 'Jan 2027', 40],
      ['label', 'Feb', 20],
    ]);
    expect(widthOf(pieces)).toBeCloseTo(100, 6);
  });

  it('leaves a leading space when the first tick is not at the start', () => {
    const pieces = monthHeader([tick('Jan 2027', 25), tick('Feb', 75)]);
    expect(pieces[0]).toMatchObject({ kind: 'space', widthPct: 25 });
    expect(widthOf(pieces)).toBeCloseTo(100, 6);
  });

  it('omits a month whose cell is narrower than the minimum, so its text is never cut', () => {
    const months = [tick('Jan 2027', 20), tick('Feb', 55), tick('Mar', 92)];
    const labels = monthHeader(months, 6, 12).filter((p) => p.kind === 'label');
    expect(labels.map((p) => p.text)).toEqual(['Jan 2027', 'Feb']);
    expect(widthOf(monthHeader(months, 6, 12))).toBeLessThanOrEqual(100 + 1e-6);
    expect(monthHeader(months).filter((p) => p.kind === 'label')).toHaveLength(3);
  });

  it('thins out a long axis to at most six labels, never overlapping', () => {
    const months = Array.from({ length: 14 }, (_, i) => tick(`M${String(i)}`, i * (100 / 14)));
    const labels = monthHeader(months).filter((p) => p.kind === 'label');
    expect(labels.length).toBeLessThanOrEqual(6);
    expect(labels.length).toBeGreaterThan(2);
    expect(widthOf(monthHeader(months))).toBeLessThanOrEqual(100 + 1e-6);
  });

  it('is empty without ticks and ignores out-of-range or non-finite positions', () => {
    expect(monthHeader([])).toEqual([]);
    const pieces = monthHeader([tick('A', -20), tick('B', Number.NaN), tick('C', 500)]);
    expect(widthOf(pieces)).toBeLessThanOrEqual(100 + 1e-6);
    for (const p of pieces) expect(p.widthPct).toBeGreaterThanOrEqual(0);
  });
});
