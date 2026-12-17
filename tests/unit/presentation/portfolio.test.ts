import { describe, expect, it } from 'vitest';

import type { CommitmentLink, StoredEvaluation } from '../../../src/application/ports';
import {
  arrCell,
  dayOf,
  deliveredOn,
  deltaInputOf,
  driversOf,
  firstAtRisk,
  forecastSource,
  forecastSourceLong,
  issueLabel,
  lastKnownStatus,
  loadPortfolio,
  previousForecast,
  statusSince,
} from '../../../src/application/presentation/portfolio';
import type { Loaded } from '../../../src/application/presentation/portfolio';
import type { Commitment } from '../../../src/domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import type { MinorUnits } from '../../../src/domain/shared/money';
import { dateOnly, instant } from '../../helpers/builders';
import { commitmentIn } from '../../helpers/commitments';
import { makeWorld } from '../../helpers/fakes';

const minor = (n: number): MinorUnits => n as MinorUnits;

let n = 0;
function ev(
  computedAt: string,
  status: EvaluationStatus,
  forecastDate: string | null,
  drivers: unknown = [],
): StoredEvaluation {
  n += 1;
  return {
    id: `e${String(n)}`,
    commitmentId: 'c1',
    computedAt: instant(computedAt),
    forecastP50: null,
    forecastP85: null,
    forecastDate: forecastDate === null ? null : dateOnly(forecastDate),
    slackDays: null,
    status,
    method: 'EXPLICIT',
    inputsHash: 'h',
    errorCode: null,
    errorDetail: null,
    snapshotJson: JSON.stringify({ drivers }),
  };
}

function link(issueKey: string, role: 'PRIMARY' | 'SUPPORTING' = 'PRIMARY'): CommitmentLink {
  return {
    commitmentId: 'c1',
    issueId: issueKey,
    issueKey,
    role,
    createdAt: instant('2026-12-01T00:00:00Z'),
    createdBy: 'acct-editor-1',
    removedAt: null,
    removedBy: null,
  };
}

const C: Commitment = commitmentIn('ACTIVE');

function loaded(over: Partial<Loaded> = {}): Loaded {
  const history = over.history ?? [];
  return {
    commitment: C,
    latest: history[0] ?? null,
    history,
    links: [],
    drivers: driversOf(history[0] ?? null),
    ...over,
  };
}

describe('driversOf (stored snapshot, defensive)', () => {
  it('reads well-formed drivers and drops malformed ones', () => {
    const good = {
      issueKey: 'PLAT-12',
      kind: 'FIX_VERSION_RELEASE',
      date: '2027-01-15',
      label: '4.2',
    };
    expect(
      driversOf(
        ev('2026-12-16T09:00:00Z', 'ON_TRACK', '2027-01-15', [good, { kind: 1 }, null, 'x']),
      ),
    ).toEqual([good]);
  });

  it('returns nothing for a missing, non-array or corrupt snapshot', () => {
    expect(driversOf(null)).toEqual([]);
    expect(
      driversOf({
        ...ev('2026-12-16T09:00:00Z', 'ON_TRACK', null),
        snapshotJson: '{"drivers":{}}',
      }),
    ).toEqual([]);
    expect(
      driversOf({ ...ev('2026-12-16T09:00:00Z', 'ON_TRACK', null), snapshotJson: 'not json' }),
    ).toEqual([]);
  });
});

describe('history readers (newest first)', () => {
  const history = [
    ev('2026-12-16T10:00:00Z', 'AT_RISK', '2027-02-12'),
    ev('2026-12-16T09:30:00Z', 'AT_RISK', '2027-02-12'),
    ev('2026-12-15T09:00:00Z', 'UNKNOWN', null),
    ev('2026-12-10T09:00:00Z', 'ON_TRACK', '2027-01-15'),
    ev('2026-12-01T09:00:00Z', 'AT_RISK', '2027-02-01'),
  ];

  it('previous forecast: the most recent different one, skipping unknown gaps', () => {
    expect(previousForecast(history)).toBe('2027-01-15');
    expect(previousForecast(history.slice(0, 2))).toBeNull();
    expect(previousForecast([ev('2026-12-16T10:00:00Z', 'UNKNOWN', null), ...history])).toBeNull();
    expect(previousForecast([])).toBeNull();
  });

  it('status since: the start of the current run', () => {
    expect(statusSince(history, 'UTC')).toBe('2026-12-16');
    expect(statusSince([], 'UTC')).toBeNull();
  });

  it('first at risk: the oldest at-risk or breached evaluation still in history', () => {
    expect(firstAtRisk(history, 'UTC')).toBe('2026-12-01');
    expect(firstAtRisk(history.slice(2, 4), 'UTC')).toBeNull();
  });

  it('last known status skips Unknown', () => {
    expect(lastKnownStatus(history.slice(2))).toBe('ON_TRACK');
    expect(lastKnownStatus([ev('2026-12-15T09:00:00Z', 'UNKNOWN', null)])).toBeNull();
  });
});

describe('dayOf', () => {
  it('uses the installation time zone, and falls back to the UTC date on a bad zone', () => {
    expect(dayOf(instant('2026-12-16T23:30:00Z'), 'Asia/Tokyo')).toBe('2026-12-17');
    expect(dayOf(instant('2026-12-16T02:00:00Z'), 'America/Los_Angeles')).toBe('2026-12-15');
    expect(dayOf(instant('2026-12-16T23:30:00Z'), 'Not/AZone')).toBe('2026-12-16');
  });
});

describe('delivery and forecast source', () => {
  it('delivered on: the latest delivered evaluation, otherwise none', () => {
    expect(
      deliveredOn(loaded({ history: [ev('2026-12-16T10:00:00Z', 'DELIVERED', '2026-12-16')] })),
    ).toBe('2026-12-16');
    expect(
      deliveredOn(loaded({ history: [ev('2026-12-16T10:00:00Z', 'ON_TRACK', '2027-01-15')] })),
    ).toBeNull();
  });

  it('names the source of the forecast, or why there is none', () => {
    const at = '2026-12-16T10:00:00Z';
    const withDriver = (d: unknown) => loaded({ history: [ev(at, 'ON_TRACK', '2027-02-12', [d])] });
    expect(
      forecastSource(
        withDriver({
          issueKey: 'PLAT-12',
          kind: 'FIX_VERSION_RELEASE',
          date: '2027-02-12',
          label: '4.2',
        }),
      ),
    ).toBe('Version 4.2 · Feb 12');
    expect(
      forecastSource(
        withDriver({ issueKey: 'PLAT-13', kind: 'ISSUE_DUE_DATE', date: '2027-02-05' }),
      ),
    ).toBe('Due date PLAT-13 · Feb 5');
    expect(
      forecastSource(withDriver({ issueKey: 'PLAT-14', kind: 'SPRINT_END', date: '2027-02-05' })),
    ).toBe('Sprint end PLAT-14 · Feb 5');
    expect(
      forecastSourceLong(
        withDriver({
          issueKey: 'PLAT-12',
          kind: 'FIX_VERSION_RELEASE',
          date: '2027-02-12',
          label: '4.2',
        }),
      ),
    ).toBe('PLAT-12 → version 4.2 release date Feb 12, 2027.');
    expect(forecastSource(loaded())).toBeNull(); // no links
    expect(
      forecastSource(loaded({ links: [link('PLAT-31')], history: [ev(at, 'WATCH', null)] })),
    ).toBe('In progress, no dates');
    expect(
      forecastSource(loaded({ links: [link('PLAT-31')], history: [ev(at, 'UNKNOWN', null)] })),
    ).toBeNull();
    // A delivered promise is not "in progress".
    expect(
      forecastSource(loaded({ links: [link('PLAT-31')], history: [ev(at, 'DELIVERED', null)] })),
    ).toBeNull();
    expect(forecastSourceLong(loaded())).toBeNull();
  });
});

describe('arrCell (the one place ARR becomes text)', () => {
  it('editors see the amount, or why it is missing', () => {
    expect(arrCell({ ...C, arr: minor(24_000_000) }, true, 'USD')).toEqual({
      kind: 'value',
      minor: 24_000_000,
      text: '$240,000',
    });
    expect(arrCell({ ...C, arr: null, isSynthetic: true }, true, 'USD')).toEqual({
      kind: 'not-in-source',
      text: 'Not in source',
    });
    expect(arrCell({ ...C, arr: null, isSynthetic: false }, true, 'USD')).toEqual({
      kind: 'not-set',
      text: 'Not set',
    });
    // A recorded zero is a real value, distinct from "not set".
    expect(arrCell({ ...C, arr: minor(0) }, true, 'USD').text).toBe('$0');
  });

  it('non-editors get "Restricted" whatever the record holds, with no amount attached', () => {
    for (const arr of [minor(24_000_000), minor(0), null]) {
      const cell = arrCell({ ...C, arr }, false, 'USD');
      expect(cell).toEqual({ kind: 'restricted', text: 'Restricted' });
      expect(Object.keys(cell)).not.toContain('minor');
    }
  });
});

describe('deltaInputOf', () => {
  const at = '2026-12-16T10:00:00Z';
  it('uses the delivery date only once the promise is delivered or fulfilled', () => {
    const history = [ev(at, 'DELIVERED', '2026-12-16')];
    expect(deltaInputOf(loaded({ history }), dateOnly('2026-12-16')).deliveredOn).toBeNull();
    for (const state of ['DELIVERED_PENDING_ACCEPTANCE', 'FULFILLED'] as const) {
      const l = loaded({ commitment: { ...C, lifecycleState: state }, history });
      expect(deltaInputOf(l, dateOnly('2026-12-16')).deliveredOn).toBe('2026-12-16');
    }
  });

  it('an Unknown evaluation never contributes a forecast; never evaluated is Unknown', () => {
    const unknown = loaded({ history: [ev(at, 'UNKNOWN', '2027-01-15')] });
    expect(deltaInputOf(unknown, dateOnly('2026-12-16'))).toMatchObject({
      status: 'UNKNOWN',
      forecastDate: null,
    });
    expect(deltaInputOf(loaded(), dateOnly('2026-12-16')).status).toBe('UNKNOWN');
  });

  it('reads a contractual threshold from the consequence', () => {
    const l = loaded({
      commitment: { ...C, consequence: 'Termination right if more than 30 days late' },
    });
    // The fixture is due Sep 30, 2026; the threshold is 30 days later.
    expect(deltaInputOf(l, dateOnly('2026-12-16')).thresholdDate).toBe('2026-10-30');
    expect(deltaInputOf(loaded(), dateOnly('2026-12-16')).thresholdDate).toBeNull();
  });
});

describe('issueLabel', () => {
  it('prefers primary links, sorts, and abbreviates long lists', () => {
    expect(issueLabel([])).toBe('No linked work');
    expect(issueLabel([link('PLAT-20', 'SUPPORTING'), link('PLAT-12')])).toBe('PLAT-12');
    expect(issueLabel([link('PLAT-9', 'SUPPORTING'), link('PLAT-3', 'SUPPORTING')])).toBe(
      'PLAT-3, PLAT-9',
    );
    expect(issueLabel([link('B-1'), link('A-1'), link('C-1'), link('D-1')])).toBe('A-1, B-1 +2');
  });
});

describe('loadPortfolio', () => {
  it('pages through every commitment and flags a truncated portfolio', async () => {
    const world = makeWorld();
    const pages: number[] = [];
    world.deps.commitments.list = (_filter, page) => {
      pages.push(page.offset);
      const items = Array.from({ length: page.limit }, (_, i) => ({
        ...C,
        id: `00000000-0000-4000-8000-${String(page.offset + i).padStart(12, '0')}` as Commitment['id'],
      }));
      return Promise.resolve({ items, total: 5000 });
    };
    const p = await loadPortfolio(world.deps);
    expect(p.items).toHaveLength(1000);
    expect(p.truncated).toBe(true);
    expect(pages).toEqual([0, 200, 400, 600, 800]);
  });

  it('stops at the last short page and is not truncated', async () => {
    const world = makeWorld();
    world.deps.commitments.list = () => Promise.resolve({ items: [C], total: 1 });
    const p = await loadPortfolio(world.deps);
    expect(p.items).toHaveLength(1);
    expect(p.truncated).toBe(false);
  });
});
