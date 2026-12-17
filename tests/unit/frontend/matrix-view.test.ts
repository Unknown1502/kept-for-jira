import { describe, expect, it } from 'vitest';

import { horizonTitle, monthCells } from '../../../src/frontend/matrix-view';

const months = [
  { label: 'Nov 2026', pct: 0 },
  { label: 'Dec', pct: 25 },
  { label: 'Jan 2027', pct: 50 },
  { label: 'Feb', pct: 75 },
];

describe('Horizon Matrix header', () => {
  it('draws each month from its own tick to the next, the last to the end of the axis', () => {
    const cells = monthCells(months);
    expect(cells.map((c) => [c.leftPct, c.widthPct])).toEqual([
      [0, 25],
      [25, 25],
      [50, 25],
      [75, 25],
    ]);
    expect(cells.reduce((n, c) => n + c.widthPct, 0)).toBe(100);
  });

  it('names the quarter span and the months', () => {
    expect(horizonTitle({ start: '2026-11-01' as never, end: '2027-02-28' as never, months })).toBe(
      'Q4 2026 — Q1 2027 Delta Horizon Timeline (Nov · Dec · Jan · Feb)',
    );
  });

  it('does not repeat a quarter when the axis stays inside one', () => {
    expect(
      horizonTitle({ start: '2026-10-01' as never, end: '2026-12-31' as never, months: [] }),
    ).toBe('Q4 2026 Delta Horizon Timeline');
  });
});
