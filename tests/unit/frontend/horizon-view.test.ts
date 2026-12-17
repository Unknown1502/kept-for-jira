import { describe, expect, it } from 'vitest';

import type { LedgerRow } from '../../../src/application/presentation/ledger-view';
import { getLedgerView } from '../../../src/application/presentation/ledger-view';
import {
  dimensionChips,
  evidenceLines,
  jiraChipValue,
  markerLabelLines,
  PILL_WIDE_PCT,
  PILL_WIDTH_PCT,
  pillLayout,
  pillText,
  QUICK_SHIFTS,
  selectedRow,
} from '../../../src/frontend/horizon-view';
import { createDemoWorld, DEMO, demoAtStep } from '../../helpers/demo-world';

async function rows(step = 1): Promise<LedgerRow[]> {
  const d = step === 1 ? await createDemoWorld() : await demoAtStep(step);
  const r = await getLedgerView(d.world.deps, { accountId: DEMO.editor }, {});
  if (!r.ok) throw new Error(r.error.message);
  return [...r.value.rows];
}
const ref = (all: readonly LedgerRow[], r: string): LedgerRow => {
  const row = all.find((x) => x.reference === r);
  if (row === undefined) throw new Error(r);
  return row;
};

describe('the four dimensions stay separate and canonical', () => {
  it('names forecast risk, lifecycle, customer acceptance and Jira, in that order', async () => {
    const c105 = ref(await rows(), 'C-105');
    expect(dimensionChips(c105)).toEqual([
      { key: 'risk', label: 'Forecast risk', value: 'Breached' },
      { key: 'lifecycle', label: 'Lifecycle', value: 'Active' },
      { key: 'acceptance', label: 'Customer acceptance', value: 'Not requested' },
      { key: 'jira', label: 'Jira', value: 'PLAT-31 (In Progress)' },
    ]);
  });

  it('says Unlinked, never an invented issue, and why a closed promise has no forecast risk', async () => {
    const all = await rows();
    expect(dimensionChips(ref(all, 'C-103')).at(3)?.value).toBe('Unlinked');
    const delivered = ref(await rows(7), 'C-102');
    expect(
      dimensionChips(delivered)
        .slice(0, 3)
        .map((c) => c.value),
    ).toEqual(['Not forecast', 'Delivered, pending acceptance', 'Awaiting response']);
  });

  it('lists at most two issues, then how many more', () => {
    const j = (key: string, status: string | null) => ({ key, status });
    expect(
      jiraChipValue([j('A-1', 'Done'), j('A-2', null), j('A-3', 'To Do'), j('A-4', 'To Do')]),
    ).toBe('A-1 (Done), A-2 +2 more');
    expect(jiraChipValue([])).toBe('Unlinked');
  });
});

describe('the slack pill uses the engine’s figure and never recomputes it', () => {
  it('words slack, lateness, past due and unplanned', async () => {
    const all = await rows();
    expect(pillText(ref(all, 'C-101'))).toBe('+16 days slack');
    expect(pillText(ref(all, 'C-105'))).toBe('6 days past due');
    expect(pillText(ref(all, 'C-103'))).toBe('Unplanned · No linked work');
    expect(pillText(ref(await rows(3), 'C-101'))).toBe('−12 days late');
  });

  it('sits over the middle of the bar, stays on the track, and widens for long wording', async () => {
    const all = await rows();
    for (const r of all) {
      const l = pillLayout(r.timeline, pillText(r));
      expect(l.leftPct).toBeGreaterThanOrEqual(0);
      expect(l.leftPct + l.widthPct).toBeLessThanOrEqual(100);
    }
    expect(pillLayout(null).widthPct).toBe(PILL_WIDTH_PCT);
    expect(pillLayout(null, 'Unplanned · No linked work').widthPct).toBe(PILL_WIDE_PCT);
  });
});

describe('date labels above the markers', () => {
  it('puts the forecast before the contract date when on track, and the reverse when late', async () => {
    const onTrack = markerLabelLines(ref(await rows(), 'C-101'));
    const titles = (lines: ReturnType<typeof markerLabelLines>): string[] =>
      lines.flat().flatMap((p) => (p.kind === 'label' ? [p.title] : []));
    expect(titles(onTrack)).toEqual(['Forecast Date', 'Contract Date']);
    const late = markerLabelLines(ref(await rows(3), 'C-101'));
    expect(titles(late)).toEqual(['Contract Date', 'Forecast Date']);
  });

  it('uses the row’s own date words and never runs off the track or overlaps on one line', async () => {
    for (const step of [1, 3, 7]) {
      for (const r of await rows(step)) {
        for (const line of markerLabelLines(r)) {
          const total = line.reduce((n, p) => n + p.widthPct, 0);
          expect(total).toBeLessThanOrEqual(100.01);
          for (const p of line) {
            if (p.kind === 'label') {
              expect([r.promised.date, r.forecast.date]).toContain(p.date);
            }
          }
        }
      }
    }
  });

  it('an unplanned promise has only its contract date', async () => {
    const lines = markerLabelLines(ref(await rows(), 'C-103'));
    expect(lines.flat().filter((p) => p.kind === 'label')).toHaveLength(1);
  });
});

describe('selection, evidence and what-if shifts', () => {
  it('keeps the selected row, otherwise the first (most urgent) row', async () => {
    const all = await rows();
    expect(selectedRow(all, ref(all, 'C-101').id)?.reference).toBe('C-101');
    expect(selectedRow(all, 'gone')?.reference).toBe('C-105');
    expect(selectedRow(all, null)?.reference).toBe('C-105');
    expect(selectedRow([], null)).toBeNull();
  });

  it('shows the formula only while the engine has a forecast to subtract', async () => {
    const all = await rows();
    expect(evidenceLines(ref(all, 'C-101'))).toMatchObject({
      contract: 'Jan\u00a031, 2027',
      forecast: 'Jan\u00a015, 2027',
      slack: '+16 days',
      formula: 'Contract date − Forecast date = +16 days slack',
    });
    expect(evidenceLines(ref(all, 'C-103')).formula).toBeNull();
    expect(evidenceLines(ref(all, 'C-105')).formula).toBeNull();
  });

  it('offers the three quick shifts of the demo script', () => {
    expect(QUICK_SHIFTS).toEqual([7, 14, 28]);
  });
});
