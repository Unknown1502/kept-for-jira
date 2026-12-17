import { describe, expect, it } from 'vitest';

import {
  consequenceThreshold,
  deltaSentence,
  detailAxis,
  estimateWidthPx,
  fullDelta,
  fullDeltaLabels,
  LABEL_WIDTHS,
  labelLayouts,
  ledgerAxis,
  ledgerRowDelta,
  miniDelta,
  miniDeltaName,
  pctOf,
  placeLabels,
} from '../../../src/application/presentation/delta';
import type {
  DeltaInput,
  LabelCandidate,
  LabelRows,
} from '../../../src/application/presentation/delta';
import { dateOnly } from '../../helpers/builders';

const TODAY = dateOnly('2026-12-16');
const DUE = dateOnly('2027-01-31');

/** C-101 after the version move: promised Jan 31, forecast Feb 12 (was Jan 15), today Dec 16. */
const C101_AFTER: DeltaInput = {
  status: 'AT_RISK',
  dueDate: DUE,
  forecastDate: dateOnly('2027-02-12'),
  previousForecastDate: dateOnly('2027-01-15'),
  deliveredOn: null,
  today: TODAY,
  thresholdDate: null,
};

const kinds = (g: { markers: readonly { kind: string }[] }) => g.markers.map((m) => m.kind);
const marker = (g: { markers: readonly { kind: string; pct: number }[] }, kind: string) =>
  g.markers.find((m) => m.kind === kind);

describe('axes', () => {
  it('pctOf places a date along the axis, and a degenerate axis puts everything mid-track', () => {
    const axis = { start: dateOnly('2027-01-01'), days: 30 };
    expect(pctOf(dateOnly('2027-01-01'), axis)).toBe(0);
    expect(pctOf(dateOnly('2027-01-16'), axis)).toBe(50);
    expect(pctOf(dateOnly('2027-01-31'), axis)).toBe(100);
    expect(pctOf(dateOnly('2026-12-22'), axis)).toBe(-33.33);
    expect(pctOf(dateOnly('2027-03-01'), { start: dateOnly('2027-03-01'), days: 0 })).toBe(50);
  });

  it('the ledger axis runs from the first of the earliest month to the end of the latest, with today', () => {
    const axis = ledgerAxis([DUE, dateOnly('2027-02-12')], TODAY);
    expect(axis).toMatchObject({
      start: '2026-12-01',
      end: '2027-02-28',
      days: 89,
    });
    // Year on the first tick and on every January.
    expect(axis.months).toEqual([
      { label: 'Dec 2026', pct: 0 },
      { label: 'Jan 2027', pct: 34.83 },
      { label: 'Feb', pct: 69.66 },
    ]);
  });

  it('the ledger axis handles a leap-year February and a year boundary', () => {
    const axis = ledgerAxis([dateOnly('2028-02-10')], dateOnly('2028-01-20'));
    expect(axis).toMatchObject({ start: '2028-01-01', end: '2028-02-29', days: 59 });
  });

  it('the detail axis keeps a 6-day margin and is never shorter than 60 days', () => {
    const wide = detailAxis([TODAY, DUE, dateOnly('2027-02-12')]);
    expect(wide).toMatchObject({ start: '2026-12-10', end: '2027-02-18', days: 70 });
    expect(wide.months).toEqual([
      { label: 'Jan 2027', pct: 31.43 },
      { label: 'Feb', pct: 75.71 },
    ]);

    const single = detailAxis([DUE]);
    expect(single).toMatchObject({ start: '2027-01-01', end: '2027-03-02', days: 60 });
    expect(pctOf(DUE, single)).toBe(50);

    // Odd padding: the extra day goes after, the total is still 60.
    const odd = detailAxis([DUE, dateOnly('2027-02-01')]);
    expect(odd.days).toBe(60);
    expect(odd.start).toBe('2027-01-02');
  });
});

describe('full delta (detail page)', () => {
  it('C-101 after the move: stake, forecast, previous forecast and today on one axis', () => {
    const g = fullDelta(C101_AFTER);
    expect(g.axis.days).toBe(70);
    expect(g.markers).toEqual([
      { kind: 'stake', date: '2027-01-31', pct: 74.29, clamped: null },
      { kind: 'forecast', date: '2027-02-12', pct: 91.43, clamped: null },
      { kind: 'previous', date: '2027-01-15', pct: 51.43, clamped: null },
      { kind: 'today', date: '2026-12-16', pct: 8.57, clamped: null },
    ]);
    // The bar spans promise to forecast in the risk colour.
    expect(g.bar).toEqual({
      fromPct: 74.29,
      toPct: 91.43,
      token: 'color.icon.warning',
      dashed: false,
    });
  });

  it('positive slack: the bar runs forecast -> promise in the on-track colour', () => {
    const g = fullDelta({
      ...C101_AFTER,
      status: 'ON_TRACK',
      forecastDate: dateOnly('2027-01-15'),
      previousForecastDate: null,
    });
    const stake = marker(g, 'stake');
    const forecast = marker(g, 'forecast');
    expect(forecast?.pct).toBeLessThan(stake?.pct ?? 0);
    expect(g.bar).toMatchObject({
      fromPct: forecast?.pct,
      toPct: stake?.pct,
      token: 'color.icon.success',
    });
    expect(kinds(g)).not.toContain('previous');
  });

  it('no previous marker when the previous forecast equals the current one', () => {
    const g = fullDelta({ ...C101_AFTER, previousForecastDate: C101_AFTER.forecastDate });
    expect(kinds(g)).toEqual(['stake', 'forecast', 'today']);
  });

  it('breached without a forecast: the bar runs from the promise to today, in danger', () => {
    const due = dateOnly('2026-12-10');
    const g = fullDelta({ ...C101_AFTER, status: 'BREACHED', dueDate: due, forecastDate: null });
    expect(kinds(g)).toEqual(['stake', 'forecast', 'previous', 'today']);
    expect(marker(g, 'forecast')).toMatchObject({ date: '2026-12-16' });
    expect(g.bar?.token).toBe('color.icon.danger');
    expect(g.bar?.fromPct).toBe(marker(g, 'stake')?.pct);
    expect(g.bar?.toPct).toBe(marker(g, 'forecast')?.pct);
  });

  it('delivered: a delivered marker, no previous, and the success colour', () => {
    const g = fullDelta({
      ...C101_AFTER,
      status: 'DELIVERED',
      deliveredOn: dateOnly('2026-12-16'),
    });
    expect(kinds(g)).toEqual(['stake', 'delivered', 'today']);
    expect(g.bar?.token).toBe('color.icon.success');
  });

  it('unknown status never draws a forecast or a slack bar', () => {
    const g = fullDelta({ ...C101_AFTER, status: 'UNKNOWN' });
    expect(kinds(g)).toEqual(['stake', 'today']);
    expect(g.bar).toBeNull();
  });

  it('unplanned: a dashed neutral line from today to the promise', () => {
    const g = fullDelta({ ...C101_AFTER, status: 'UNPLANNED', forecastDate: null });
    expect(g.bar).toMatchObject({ dashed: true, token: 'color.border.bold' });
    expect(g.bar?.fromPct).toBe(marker(g, 'today')?.pct);
    expect(g.bar?.toPct).toBe(marker(g, 'stake')?.pct);
  });

  it('draws a contractual threshold only on the detail delta', () => {
    const input = { ...C101_AFTER, thresholdDate: dateOnly('2027-03-02') };
    expect(kinds(fullDelta(input))).toContain('threshold');
    const axis = ledgerAxis([DUE, dateOnly('2027-02-12')], TODAY);
    expect(kinds(ledgerRowDelta(input, axis))).not.toContain('threshold');
    expect(kinds(miniDelta(input))).not.toContain('threshold');
  });
});

describe('ledger row delta (shared calendar)', () => {
  it('places every row on the same axis and includes today', () => {
    const axis = ledgerAxis([DUE, dateOnly('2027-02-12')], TODAY);
    const g = ledgerRowDelta(C101_AFTER, axis);
    expect(g.axis).toBe(axis);
    expect(kinds(g)).toEqual(['stake', 'forecast', 'previous', 'today']);
    expect(marker(g, 'today')?.pct).toBe(16.85); // Dec 16 is day 15 of 89
  });

  it('clamps to the track when a date falls outside the axis', () => {
    const axis = ledgerAxis([DUE], TODAY); // ends Jan 31
    const g = ledgerRowDelta(C101_AFTER, axis);
    expect(marker(g, 'forecast')?.pct).toBe(100);
    expect(g.bar?.toPct).toBe(100);
    for (const m of g.markers) {
      expect(m.pct).toBeGreaterThanOrEqual(0);
      expect(m.pct).toBeLessThanOrEqual(100);
    }
  });
});

describe('mini delta (fixed +/-30-day scale)', () => {
  it('C-101: +16 before the move and -12 after, the promise always at the centre', () => {
    const before = miniDelta({
      ...C101_AFTER,
      status: 'ON_TRACK',
      forecastDate: dateOnly('2027-01-15'),
      previousForecastDate: null,
    });
    expect(before.markers).toEqual([
      { kind: 'stake', date: '2027-01-31', pct: 50, clamped: null },
      { kind: 'forecast', date: '2027-01-15', pct: 27.6, clamped: null },
    ]);
    expect(before.bar).toEqual({
      fromPct: 27.6,
      toPct: 50,
      token: 'color.icon.success',
      dashed: false,
    });

    const after = miniDelta(C101_AFTER);
    expect(marker(after, 'forecast')).toMatchObject({ pct: 66.8, clamped: null });
    expect(after.bar).toMatchObject({ fromPct: 50, toPct: 66.8, token: 'color.icon.warning' });
    // Mini drops previous forecast, today and threshold.
    expect(kinds(after)).toEqual(['stake', 'forecast']);
  });

  it('C-104: a forecast 59 days early stops 8% from the edge and says so', () => {
    const input: DeltaInput = {
      ...C101_AFTER,
      status: 'ON_TRACK',
      dueDate: dateOnly('2027-03-15'),
      forecastDate: dateOnly('2027-01-15'),
      previousForecastDate: null,
    };
    const g = miniDelta(input);
    expect(marker(g, 'forecast')).toMatchObject({ pct: 8, clamped: 'before' });
    expect(g.bar).toMatchObject({ fromPct: 8, toPct: 50 });
    expect(miniDeltaName(input, g)).toBe(
      'The forecast, Jan 15, 2027, is 59 days before the promised Mar 15, 2027. The forecast is more than 30 days before the promise, beyond the scale.',
    );
  });

  it('a late forecast beyond the scale stops at 92%', () => {
    const g = miniDelta({ ...C101_AFTER, forecastDate: dateOnly('2027-04-30') });
    expect(marker(g, 'forecast')).toMatchObject({ pct: 92, clamped: 'after' });
    expect(g.bar).toMatchObject({ fromPct: 50, toPct: 92 });
  });

  it('exactly 30 days out is on the scale, not clamped', () => {
    const g = miniDelta({ ...C101_AFTER, forecastDate: dateOnly('2027-03-02') });
    expect(marker(g, 'forecast')).toMatchObject({ pct: 92, clamped: null });
  });

  it('unplanned: the dashed line starts where today sits on the same scale as the markers', () => {
    const input: DeltaInput = {
      ...C101_AFTER,
      status: 'UNPLANNED',
      forecastDate: null,
      previousForecastDate: null,
      today: dateOnly('2027-01-16'), // 15 days before the promise
    };
    const g = miniDelta(input);
    // 50 - 15/30 * 42 = 29 on the mini scale (not 25, the linear 60-day position).
    expect(g.bar).toEqual({ fromPct: 29, toPct: 50, token: 'color.border.bold', dashed: true });

    // Today far before the promise: stopped at the edge like any marker.
    const far = miniDelta({ ...input, today: TODAY });
    expect(far.bar).toMatchObject({ fromPct: 8, toPct: 50, dashed: true });
  });

  it('a mini delta never sits outside its edges', () => {
    for (const offset of [-400, -31, -30, -1, 0, 1, 30, 31, 400]) {
      const f = new Date(Date.UTC(2027, 0, 31 + offset)).toISOString().slice(0, 10);
      const g = miniDelta({ ...C101_AFTER, forecastDate: dateOnly(f) });
      for (const m of g.markers) {
        expect(m.pct).toBeGreaterThanOrEqual(8);
        expect(m.pct).toBeLessThanOrEqual(92);
      }
      expect(g.bar?.fromPct).toBeGreaterThanOrEqual(8);
      expect(g.bar?.toPct).toBeLessThanOrEqual(92);
    }
  });
});

describe('the delta as a sentence (accessible name)', () => {
  it('C-101 after the move', () => {
    expect(deltaSentence(C101_AFTER)).toBe(
      'The forecast, Feb 12, 2027, is 12 days after the promised Jan 31, 2027.',
    );
  });

  it('early, on the date, breached, unplanned, unknown, no forecast', () => {
    expect(deltaSentence({ ...C101_AFTER, forecastDate: dateOnly('2027-01-15') })).toBe(
      'The forecast, Jan 15, 2027, is 16 days before the promised Jan 31, 2027.',
    );
    expect(deltaSentence({ ...C101_AFTER, forecastDate: DUE })).toBe(
      'The forecast, Jan 31, 2027, is on the promised date.',
    );
    expect(
      deltaSentence({ ...C101_AFTER, status: 'BREACHED', dueDate: dateOnly('2026-12-10') }),
    ).toBe('The promised Dec 10, 2026 passed 6 days ago and the work is not delivered.');
    expect(deltaSentence({ ...C101_AFTER, status: 'UNPLANNED', forecastDate: null })).toBe(
      'No Jira work is linked, so there is no forecast for the promised Jan 31, 2027.',
    );
    expect(deltaSentence({ ...C101_AFTER, status: 'UNKNOWN' })).toBe(
      'Kept could not establish a forecast for the promised Jan 31, 2027. It is not shown as healthy.',
    );
    expect(deltaSentence({ ...C101_AFTER, status: 'ON_TRACK', forecastDate: null })).toBe(
      'There is no forecast for the promised Jan 31, 2027.',
    );
  });

  it('one day is singular everywhere', () => {
    expect(deltaSentence({ ...C101_AFTER, forecastDate: dateOnly('2027-02-01') })).toBe(
      'The forecast, Feb 1, 2027, is 1 day after the promised Jan 31, 2027.',
    );
    expect(deltaSentence({ ...C101_AFTER, forecastDate: dateOnly('2027-01-30') })).toContain(
      'is 1 day before',
    );
    expect(
      deltaSentence({ ...C101_AFTER, status: 'BREACHED', dueDate: dateOnly('2026-12-15') }),
    ).toContain('passed 1 day ago');
    expect(
      deltaSentence({ ...C101_AFTER, status: 'DELIVERED', deliveredOn: dateOnly('2027-01-30') }),
    ).toContain('1 day before the contract date');
    expect(
      deltaSentence({ ...C101_AFTER, status: 'DELIVERED', deliveredOn: dateOnly('2027-02-01') }),
    ).toContain('1 day after the contract date');
  });

  it('delivered: waiting for the customer, then confirmed', () => {
    const delivered = {
      ...C101_AFTER,
      status: 'DELIVERED' as const,
      dueDate: dateOnly('2027-02-15'),
      deliveredOn: TODAY,
    };
    expect(deltaSentence(delivered)).toBe(
      'Delivered Dec 16, 2026, 61 days before the contract date, and waiting for the customer to confirm.',
    );
    expect(deltaSentence({ ...delivered, fulfilledOn: TODAY })).toBe(
      'Delivered Dec 16, 2026 and confirmed by the customer on Dec 16, 2026. The promise was kept, 61 days before the contract date.',
    );
    expect(deltaSentence({ ...delivered, deliveredOn: dateOnly('2027-02-15') })).toContain(
      'on the contract date',
    );
  });
});

describe('consequence threshold', () => {
  it('reads "more than N days late" and dates it from the promise', () => {
    expect(consequenceThreshold('Service credit of 10% if more than 30 days late', DUE)).toEqual({
      date: '2027-03-02',
      label: 'Service credit of 10% after Mar 2',
    });
    expect(
      consequenceThreshold('termination right if more than 14 calendar days late', DUE)?.label,
    ).toBe('Termination right after Feb 14');
    expect(consequenceThreshold('Penalty if more than 1 day late', DUE)?.date).toBe('2027-02-01');
  });

  it('falls back to a neutral label when the lead-in is long, and to null when nothing matches', () => {
    expect(
      consequenceThreshold(
        'A very long consequence description that runs well past forty characters if more than 5 days late',
        DUE,
      )?.label,
    ).toBe('Consequence after Feb 5');
    expect(consequenceThreshold(null, DUE)).toBeNull();
    expect(consequenceThreshold('Renewal at risk', DUE)).toBeNull();
    expect(consequenceThreshold('more than 1000 days late', DUE)).toBeNull();
  });
});

describe('label placement per layout band', () => {
  const geometry = fullDelta(C101_AFTER);
  const candidates = fullDeltaLabels(C101_AFTER, geometry, null, '');

  function assertValid(rows: LabelRows, width: number, all: readonly LabelCandidate[]): void {
    const placedIds: string[] = [];
    for (const row of [rows.above, rows.below]) {
      for (let i = 0; i < row.length; i += 1) {
        const p = row[i];
        if (p === undefined) continue;
        placedIds.push(p.id);
        // Inside the track.
        expect(p.leftPct).toBeGreaterThanOrEqual(0);
        expect(p.leftPct + p.widthPct).toBeLessThanOrEqual(100.02);
        // Sorted, and at least 8 px apart from the previous label in the same row.
        const prev = row[i - 1];
        if (prev !== undefined) {
          const gapPx = ((p.leftPct - (prev.leftPct + prev.widthPct)) / 100) * width;
          expect(gapPx).toBeGreaterThanOrEqual(8 - 0.5);
        }
        // The text is one of the candidate's own wordings.
        const c = all.find((x) => x.id === p.id);
        expect(c?.variants).toContain(p.text);
      }
    }
    // Every candidate is placed once or reported as dropped.
    expect([...placedIds, ...rows.dropped].sort()).toEqual(all.map((c) => c.id).sort());
  }

  it('builds the design wording for each marker', () => {
    expect(candidates.map((c) => [c.id, c.variants[0]])).toEqual([
      ['stake', 'Promised Jan 31, 2027'],
      ['forecast', 'Forecast Feb 12, 2027'],
      ['previous', 'Previous forecast Jan 15'],
      ['today', 'Today Dec 16'],
    ]);
  });

  it('wide and extra wide tracks: every label fits with its full wording', () => {
    const layouts = labelLayouts(candidates);
    for (const width of ['xwide', 'wide'] as const) {
      const rows = layouts[width];
      assertValid(rows, LABEL_WIDTHS[width], candidates);
      expect(rows.dropped).toEqual([]);
      expect(rows.above.map((p) => p.text)).toEqual(['Promised Jan 31, 2027']);
      expect(rows.below.map((p) => p.text)).toEqual([
        'Today Dec 16',
        'Previous forecast Jan 15',
        'Forecast Feb 12, 2027',
      ]);
    }
  });

  it('the narrow track shortens wording so no label is dropped, and never overlaps', () => {
    const rows = labelLayouts(candidates).narrow;
    assertValid(rows, LABEL_WIDTHS.narrow, candidates);
    expect(rows.dropped).toEqual([]);
    expect(rows.droppedText).toEqual([]);
    const ids = [...rows.above, ...rows.below].map((p) => p.id).sort();
    expect(ids).toEqual(['forecast', 'previous', 'stake', 'today']);
    // The previous forecast is there, in its shortest wording.
    expect(rows.below.find((p) => p.id === 'previous')?.text).toMatch(/^Was /);
    // Wording is shortened for every label together, so the row stays even.
    const forecast = rows.below.find((p) => p.id === 'forecast');
    expect((forecast?.leftPct ?? 0) + (forecast?.widthPct ?? 0)).toBeLessThanOrEqual(100.02);
  });

  it('a label that cannot fit even in its shortest wording is reported with its full text', () => {
    const at = (
      id: string,
      row: 'above' | 'below',
      priority: number,
      full: string,
      short: string,
    ) => ({
      id,
      pct: 50,
      row,
      priority,
      variants: [full, short],
    });
    // Two rows, 60 px: only one short label fits per row, so the lower-priority ones are dropped.
    const crowded = [
      at('a', 'above', 4, 'Promised Jan 31, 2027', 'Jan 31'),
      at('b', 'above', 3, 'Consequence after Mar 2', 'Mar 2'),
      at('c', 'below', 2, 'Forecast Feb 12, 2027', 'Feb 12'),
      at('d', 'below', 1, 'Today Dec 16', 'Dec 16'),
    ];
    const rows = placeLabels(crowded, 60);
    // Two short labels fit (one per row); the other two are dropped, each reported in full.
    expect(rows.above.length + rows.below.length).toBe(2);
    expect(rows.dropped).toHaveLength(2);
    expect(rows.droppedText).toEqual(
      rows.dropped.map((id) => crowded.find((c) => c.id === id)?.variants[0]),
    );
  });

  it('keeps the fuller wording when shortening would not save a label', () => {
    const rows = placeLabels(candidates, 740);
    expect(rows.dropped).toEqual([]);
    expect(rows.above.map((p) => p.text)).toEqual(['Promised Jan 31, 2027']);
  });

  it('the medium track keeps every fact, with the previous forecast in its short wording', () => {
    const rows = labelLayouts(candidates).medium;
    assertValid(rows, LABEL_WIDTHS.medium, candidates);
    expect(rows.dropped).toEqual([]);
    expect(rows.below.map((p) => p.text)).toEqual([
      'Today Dec\u00a016',
      'Previous Jan\u00a015',
      'Forecast Feb\u00a012, 2027',
    ]);
  });

  it('track widths are the smallest each layout band can have, in ascending order', () => {
    expect(LABEL_WIDTHS).toEqual({ narrow: 250, medium: 430, wide: 600, xwide: 740 });
  });

  it('uses a shorter wording before dropping a label', () => {
    // "Promised Jan 31, 2027" needs 139 px; at 120 px the short form fits.
    expect(estimateWidthPx('Promised Jan 31, 2027')).toBe(139);
    const rows = placeLabels(candidates.slice(0, 1), 120);
    expect(rows.above.map((p) => p.text)).toEqual(['Promised Jan 31']);
    // Nothing fits in 20 px.
    expect(placeLabels(candidates.slice(0, 1), 20).dropped).toEqual(['stake']);
  });

  it('on a collision the higher priority keeps its row and the other moves to the free row', () => {
    const rows = placeLabels(
      [
        { id: 'low', pct: 50, row: 'above', priority: 1, variants: ['Low priority label'] },
        { id: 'high', pct: 50, row: 'above', priority: 9, variants: ['High priority label'] },
      ],
      300,
    );
    expect(rows.above.map((p) => p.id)).toEqual(['high']);
    expect(rows.below.map((p) => p.id)).toEqual(['low']);
    expect(rows.dropped).toEqual([]);
  });

  it('a breached promise with no forecast has no forecast label (its "forecast" marker is today)', () => {
    const input: DeltaInput = {
      ...C101_AFTER,
      status: 'BREACHED',
      dueDate: dateOnly('2026-12-10'),
      forecastDate: null,
      previousForecastDate: null,
    };
    const ids = fullDeltaLabels(input, fullDelta(input), null, ', demo clock').map((c) => c.id);
    expect(ids).toEqual(['stake', 'today']);
  });

  it('threshold label uses the contract wording, with a short fallback', () => {
    const input = { ...C101_AFTER, thresholdDate: dateOnly('2027-03-02') };
    const labels = fullDeltaLabels(input, fullDelta(input), 'Service credit after Mar 2', '');
    expect(labels.find((c) => c.id === 'threshold')?.variants).toEqual([
      'Service credit after Mar 2',
      'Consequence Mar 2',
      'After Mar 2',
    ]);
    // Without a label the threshold marker gets no text at all.
    expect(fullDeltaLabels(input, fullDelta(input), null, '').map((c) => c.id)).not.toContain(
      'threshold',
    );
  });
});
