import { describe, expect, it } from 'vitest';

import { computeExposure } from '../../../src/domain/forecast/exposure';
import type { ExposureItem } from '../../../src/domain/forecast/exposure';
import { customerKey } from '../../../src/domain/commitments/commitment.rules';
import { parseMinorUnits } from '../../../src/domain/shared/money';
import { dateOnly } from '../../helpers/builders';

function arr(n: number) {
  const r = parseMinorUnits(n);
  if (!r.ok) throw new Error('bad fixture');
  return r.value;
}

let seq = 0;
function item(overrides: Partial<ExposureItem> = {}): ExposureItem {
  seq += 1;
  const customerName = overrides.customerName ?? 'Northwind Demo Co';
  return {
    commitmentId: `c-${String(seq)}`,
    customerKey: customerKey(null, customerName),
    customerName,
    dueDate: dateOnly('2026-09-15'),
    arr: arr(100_000),
    lifecycleState: 'ACTIVE',
    riskStatus: 'AT_RISK',
    isSynthetic: false,
    ...overrides,
  };
}

function totalOf(items: ExposureItem[], options?: Parameters<typeof computeExposure>[1]) {
  const r = computeExposure(items, options);
  if (!r.ok) throw new Error('unexpected overflow');
  return r.value;
}

describe('computeExposure: ARR on AT_RISK and BREACHED commitments only', () => {
  it('sums AT_RISK and BREACHED ARR', () => {
    const e = totalOf([
      item({ riskStatus: 'AT_RISK', arr: arr(100_000) }),
      item({ riskStatus: 'BREACHED', arr: arr(250_000) }),
    ]);
    expect(e.totalExposedMinor).toBe(350_000);
    expect(e.exposedCount).toBe(2);
  });

  it.each(['ON_TRACK', 'WATCH', 'UNPLANNED', 'UNKNOWN', 'DELIVERED'] as const)(
    'does not count %s as exposed',
    (riskStatus) => {
      expect(totalOf([item({ riskStatus })]).totalExposedMinor).toBe(0);
    },
  );

  it('only counts open lifecycle states (ACTIVE, DELIVERED_PENDING_ACCEPTANCE)', () => {
    const e = totalOf([
      item({ lifecycleState: 'ACTIVE' }),
      item({ lifecycleState: 'DELIVERED_PENDING_ACCEPTANCE' }),
      item({ lifecycleState: 'DRAFT' }),
      item({ lifecycleState: 'FULFILLED' }),
      item({ lifecycleState: 'WAIVED' }),
    ]);
    expect(e.exposedCount).toBe(2);
  });

  it('excludes synthetic demo data unless explicitly requested', () => {
    const items = [item({ isSynthetic: true, arr: arr(500_000) }), item({ arr: arr(100_000) })];
    expect(totalOf(items).totalExposedMinor).toBe(100_000);
    expect(totalOf(items, { includeSynthetic: true }).totalExposedMinor).toBe(600_000);
  });
});

describe('computeExposure: groupings stay consistent with the total', () => {
  const items = [
    item({ customerName: 'Northwind Demo Co', dueDate: dateOnly('2026-09-15'), arr: arr(300_000) }),
    item({ customerName: 'Northwind Demo Co', dueDate: dateOnly('2026-10-02'), arr: arr(100_000) }),
    item({
      customerName: 'Contoso Sample Ltd',
      dueDate: dateOnly('2026-09-30'),
      arr: arr(200_000),
    }),
  ];

  it('groups by customer, largest exposure first', () => {
    const e = totalOf(items);
    expect(e.byCustomer.map((c) => [c.customerName, c.exposedMinor, c.count])).toEqual([
      ['Northwind Demo Co', 400_000, 2],
      ['Contoso Sample Ltd', 200_000, 1],
    ]);
  });

  it('groups by due month, chronologically', () => {
    const e = totalOf(items);
    expect(e.byDueMonth.map((m) => [m.month, m.exposedMinor])).toEqual([
      ['2026-09', 500_000],
      ['2026-10', 100_000],
    ]);
  });

  it('total equals the sum of each grouping (ledger, customer and report views must agree)', () => {
    const e = totalOf(items);
    const sum = (xs: readonly { exposedMinor: number }[]) =>
      xs.reduce((a, x) => a + x.exposedMinor, 0);
    expect(sum(e.byCustomer)).toBe(e.totalExposedMinor);
    expect(sum(e.byDueMonth)).toBe(e.totalExposedMinor);
  });

  it('collapses the same customer written differently when there is no org id', () => {
    const e = totalOf([
      item({
        customerName: 'Northwind Demo Co',
        customerKey: customerKey(null, 'Northwind Demo Co'),
      }),
      item({
        customerName: '  NORTHWIND   demo co ',
        customerKey: customerKey(null, '  NORTHWIND   demo co '),
      }),
    ]);
    expect(e.byCustomer).toHaveLength(1);
    expect(e.byCustomer[0]?.count).toBe(2);
  });

  it('uses the org id as the identity when present, so renamed customers still group', () => {
    const e = totalOf([
      item({ customerName: 'Northwind', customerKey: customerKey('org-42', 'Northwind') }),
      item({
        customerName: 'Northwind Traders',
        customerKey: customerKey('org-42', 'Northwind Traders'),
      }),
      item({ customerName: 'Northwind', customerKey: customerKey(null, 'Northwind') }),
    ]);
    expect(e.byCustomer).toHaveLength(2);
  });
});

describe('computeExposure: safety', () => {
  it('fails instead of returning a wrong total when ARR would overflow', () => {
    const r = computeExposure([item({ arr: arr(Number.MAX_SAFE_INTEGER) }), item({ arr: arr(1) })]);
    expect(r.ok).toBe(false);
  });

  it('is empty-safe', () => {
    const e = totalOf([]);
    expect(e).toEqual({ totalExposedMinor: 0, exposedCount: 0, byCustomer: [], byDueMonth: [] });
  });
});
