import { describe, expect, it } from 'vitest';

import { evaluateCommitment } from '../../../src/domain/forecast/evaluate-commitment';
import { DEFAULT_FORECAST_CONFIG } from '../../../src/domain/forecast/forecast.types';
import type { DeliveryFacts } from '../../../src/domain/forecast/forecast.types';
import { applyVersionDate } from '../../../src/domain/forecast/simulate-slip';
import { child, clockOn, dateOnly, doneIssue, facts, issue, version } from '../../helpers/builders';

const clock = clockOn('2026-12-12');
const subject = { dueDate: dateOnly('2027-01-31'), graceDays: 0 };
const NEW = dateOnly('2027-02-10');

const forecastOf = (f: DeliveryFacts): string | null =>
  evaluateCommitment(subject, f, clock, DEFAULT_FORECAST_CONFIG).forecastDate;

describe('applyVersionDate (release what-if)', () => {
  it('sets the date of the one version, on the issue and on its open children', () => {
    const f = facts([
      issue({
        issueId: '1',
        fixVersions: [version('4.2', '2027-01-15')],
        openChildren: [child({ issueKey: 'C-1', fixVersions: [version('4.2', '2027-01-15')] })],
        openChildCount: 1,
      }),
    ]);
    const moved = applyVersionDate(f, 'v-4.2', NEW);
    if (moved.outcome !== 'AVAILABLE' || moved.issues[0]?.availability !== 'OK') throw new Error();
    expect(moved.issues[0].fixVersions[0]?.releaseDate).toBe(NEW);
    expect(moved.issues[0].openChildren[0]?.fixVersions[0]?.releaseDate).toBe(NEW);
  });

  it('leaves every other version, due date and issue alone', () => {
    const f = facts([
      issue({
        issueId: '1',
        dueDate: '2027-01-05',
        fixVersions: [version('4.2', '2027-01-15'), version('5.0', '2027-03-01')],
      }),
      issue({ issueId: '2', fixVersions: [version('4.1', '2027-01-20')] }),
    ]);
    const moved = applyVersionDate(f, 'v-4.2', NEW);
    if (moved.outcome !== 'AVAILABLE') throw new Error();
    const [a, b] = moved.issues;
    if (a?.availability !== 'OK' || b?.availability !== 'OK') throw new Error();
    expect(a.dueDate).toBe('2027-01-05');
    expect(a.fixVersions.map((v) => v.releaseDate)).toEqual([NEW, '2027-03-01']);
    expect(b.fixVersions[0]?.releaseDate).toBe('2027-01-20');
  });

  it('never moves a released version: that is history, not a plan', () => {
    const f = facts([issue({ issueId: '1', fixVersions: [version('4.2', '2027-01-15', true)] })]);
    const moved = applyVersionDate(f, 'v-4.2', NEW);
    expect(moved).toBe(f);
  });

  it('never moves a version that has no release date (there is nothing to move)', () => {
    const f = facts([issue({ issueId: '1', fixVersions: [version('4.2', null)] })]);
    expect(applyVersionDate(f, 'v-4.2', NEW)).toBe(f);
  });

  it('returns the same facts when the version appears nowhere, so callers can tell', () => {
    const f = facts([issue({ issueId: '1', fixVersions: [version('4.2', '2027-01-15')] })]);
    expect(applyVersionDate(f, 'v-other', NEW)).toBe(f);
  });

  it('does not touch done issues or unavailable facts', () => {
    const done = facts([
      doneIssue('2026-12-01', { issueId: '1', fixVersions: [version('4.2', '2027-01-15')] }),
    ]);
    expect(applyVersionDate(done, 'v-4.2', NEW)).toBe(done);
    const down: DeliveryFacts = {
      outcome: 'UNAVAILABLE',
      fetchedAt: clock.now,
      reason: 'FETCH_FAILED',
      detail: 'x',
    };
    expect(applyVersionDate(down, 'v-4.2', NEW)).toBe(down);
  });

  it('never mutates its input', () => {
    const f = facts([issue({ issueId: '1', fixVersions: [version('4.2', '2027-01-15')] })]);
    const before = JSON.stringify(f);
    applyVersionDate(f, 'v-4.2', NEW);
    expect(JSON.stringify(f)).toBe(before);
  });

  it('feeds the one engine: a later release moves the forecast, an earlier one moves it back', () => {
    const f = facts([issue({ issueId: '1', fixVersions: [version('4.2', '2027-01-15')] })], {
      fetchedAt: clock.now,
    });
    expect(forecastOf(f)).toBe('2027-01-15');
    expect(forecastOf(applyVersionDate(f, 'v-4.2', NEW))).toBe('2027-02-10');
    expect(forecastOf(applyVersionDate(f, 'v-4.2', dateOnly('2027-01-02')))).toBe('2027-01-02');
  });

  it('a later date on a version that is not the latest driver changes nothing', () => {
    const f = facts(
      [
        issue({
          issueId: '1',
          fixVersions: [version('4.2', '2027-01-15'), version('5.0', '2027-03-01')],
        }),
      ],
      { fetchedAt: clock.now },
    );
    expect(forecastOf(applyVersionDate(f, 'v-4.2', NEW))).toBe(forecastOf(f));
  });
});
