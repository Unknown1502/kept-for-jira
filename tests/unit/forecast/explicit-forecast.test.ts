import { describe, expect, it } from 'vitest';

import {
  collectExplicitDrivers,
  explicitForecastDate,
} from '../../../src/domain/forecast/explicit-forecast';
import { child, dateOnly, issue, version } from '../../helpers/builders';

describe('collectExplicitDrivers: which dates count toward E', () => {
  it('returns nothing when the open work carries no dates', () => {
    expect(collectExplicitDrivers([issue()])).toEqual([]);
    expect(explicitForecastDate([])).toBeNull();
  });

  it('counts the linked issue due date', () => {
    const drivers = collectExplicitDrivers([issue({ issueKey: 'KEPT-1', dueDate: '2026-08-01' })]);
    expect(drivers).toEqual([
      { issueKey: 'KEPT-1', kind: 'ISSUE_DUE_DATE', date: dateOnly('2026-08-01'), label: null },
    ]);
  });

  it('counts unreleased fix versions that have a release date, and ignores the rest', () => {
    const drivers = collectExplicitDrivers([
      issue({
        issueKey: 'KEPT-1',
        fixVersions: [
          version('2.0', '2026-09-15'),
          version('1.9', '2026-05-01', true), // already released: not a forecast of remaining work
          version('3.0', null), // unreleased but undated
        ],
      }),
    ]);
    expect(drivers).toEqual([
      {
        issueKey: 'KEPT-1',
        kind: 'FIX_VERSION_RELEASE',
        date: dateOnly('2026-09-15'),
        label: '2.0',
      },
    ]);
  });

  it('counts sprint end dates, due dates and fix versions of open child issues', () => {
    const drivers = collectExplicitDrivers([
      issue({
        issueKey: 'KEPT-1',
        openChildCount: 3,
        openChildren: [
          child({ issueKey: 'KEPT-2', sprintEndDate: '2026-07-10' }),
          child({ issueKey: 'KEPT-3', dueDate: '2026-07-20' }),
          child({ issueKey: 'KEPT-4', fixVersions: [version('2.1', '2026-07-30')] }),
        ],
      }),
    ]);
    expect(drivers.map((d) => [d.issueKey, d.kind, d.date])).toEqual([
      ['KEPT-4', 'FIX_VERSION_RELEASE', '2026-07-30'],
      ['KEPT-3', 'ISSUE_DUE_DATE', '2026-07-20'],
      ['KEPT-2', 'SPRINT_END', '2026-07-10'],
    ]);
  });

  it('E is the latest applicable date across every source', () => {
    const drivers = collectExplicitDrivers([
      issue({ dueDate: '2026-08-01', fixVersions: [version('2.0', '2026-09-15')] }),
      issue({ openChildCount: 1, openChildren: [child({ sprintEndDate: '2026-10-02' })] }),
    ]);
    expect(explicitForecastDate(drivers)).toBe('2026-10-02');
  });

  it('orders drivers deterministically: latest first, then by key, then by kind', () => {
    const drivers = collectExplicitDrivers([
      issue({ issueKey: 'KEPT-9', dueDate: '2026-08-01' }),
      issue({
        issueKey: 'KEPT-1',
        dueDate: '2026-08-01',
        fixVersions: [version('v', '2026-08-01')],
      }),
    ]);
    expect(drivers.map((d) => `${d.issueKey}:${d.kind}`)).toEqual([
      'KEPT-1:FIX_VERSION_RELEASE',
      'KEPT-1:ISSUE_DUE_DATE',
      'KEPT-9:ISSUE_DUE_DATE',
    ]);
  });
});
