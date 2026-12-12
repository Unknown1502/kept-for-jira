import { describe, expect, it } from 'vitest';

import { evaluateCommitment } from '../../../src/domain/forecast/evaluate-commitment';
import { DEFAULT_FORECAST_CONFIG } from '../../../src/domain/forecast/forecast.types';
import type {
  AvailableIssueFact,
  DeliveryFacts,
} from '../../../src/domain/forecast/forecast.types';
import {
  applyDelay,
  issueDeliveryDate,
  MAX_SLIP_DAYS,
} from '../../../src/domain/forecast/simulate-slip';
import {
  child,
  clockOn,
  dateOnly,
  doneIssue,
  facts,
  issue,
  unavailableIssue,
  version,
} from '../../helpers/builders';

const clock = clockOn('2026-12-12');
const subject = { dueDate: dateOnly('2027-01-31'), graceDays: 0 };

const epic = (): AvailableIssueFact =>
  issue({
    issueId: '10001',
    issueKey: 'PLAT-12',
    dueDate: '2027-01-10',
    fixVersions: [version('4.2', '2027-01-15'), version('old', '2026-01-01', true)],
    openChildren: [
      child({
        issueKey: 'PLAT-13',
        dueDate: '2027-01-12',
        sprintEndDate: '2027-01-05',
        fixVersions: [version('4.2b', '2027-01-14')],
      }),
    ],
    openChildCount: 1,
  });

describe('issueDeliveryDate', () => {
  it('is the latest date the issue’s own open work lands on', () => {
    expect(issueDeliveryDate(facts([epic()]), '10001')).toBe('2027-01-15');
  });

  it.each([
    ['an unknown issue', facts([epic()]), '99999'],
    ['a done issue', facts([doneIssue('2026-12-01', { issueId: '10001' })]), '10001'],
    ['an issue without dates', facts([issue({ issueId: '10001' })]), '10001'],
    [
      'an unavailable issue',
      facts([{ ...unavailableIssue('NOT_FOUND'), issueId: '10001' }]),
      '10001',
    ],
  ])('is null for %s', (_name, f, id) => {
    expect(issueDeliveryDate(f, id)).toBeNull();
  });

  it('is null when Jira could not be read at all', () => {
    expect(
      issueDeliveryDate(
        {
          outcome: 'UNAVAILABLE',
          fetchedAt: facts([]).fetchedAt,
          reason: 'FETCH_FAILED',
          detail: 'x',
        },
        '10001',
      ),
    ).toBeNull();
  });
});

describe('applyDelay (pure what-if)', () => {
  it('moves every date the target owns: due date, open versions, children, sprint end', () => {
    const f = facts([epic()]);
    const shifted = applyDelay(f, '10001', 14);
    const i = (shifted as Extract<DeliveryFacts, { outcome: 'AVAILABLE' }>)
      .issues[0] as AvailableIssueFact;
    expect(i.dueDate).toBe('2027-01-24');
    expect(i.fixVersions.map((v) => v.releaseDate)).toEqual(['2027-01-29', '2026-01-01']); // released stays
    expect(i.openChildren[0]).toMatchObject({
      dueDate: '2027-01-26',
      sprintEndDate: '2027-01-19',
    });
    expect(i.openChildren[0]?.fixVersions[0]?.releaseDate).toBe('2027-01-28');
  });

  it('never mutates its input', () => {
    const f = facts([epic()]);
    const before = JSON.stringify(f);
    applyDelay(f, '10001', 30);
    expect(JSON.stringify(f)).toBe(before);
  });

  it('leaves other issues, done issues and unavailable facts untouched', () => {
    const other = issue({ issueId: '10002', issueKey: 'PLAT-2', dueDate: '2027-02-01' });
    const done = doneIssue('2026-12-01', { issueId: '10001' });
    const f = facts([other, done]);
    expect(applyDelay(f, '10001', 20)).toEqual(f);
    expect(applyDelay(f, '10002', 0)).toBe(f);
  });

  it('is the identity for a zero delay and for unreadable Jira data', () => {
    const f = facts([epic()]);
    expect(applyDelay(f, '10001', 0)).toBe(f);
    const down = {
      outcome: 'UNAVAILABLE',
      fetchedAt: f.fetchedAt,
      reason: 'FETCH_FAILED',
      detail: 'x',
    } as const;
    expect(applyDelay(down, '10001', 10)).toBe(down);
  });

  it.each([-1, 1.5, MAX_SLIP_DAYS + 1, Number.NaN])('rejects a delay of %s', (days) => {
    expect(() => applyDelay(facts([epic()]), '10001', days)).toThrow(RangeError);
  });

  it('feeds the one engine: 28 days moves a 15 Jan release to 12 Feb and the promise is late by 12', () => {
    const f = facts(
      [
        issue({
          issueId: '10001',
          issueKey: 'PLAT-12',
          fixVersions: [version('4.2', '2027-01-15')],
        }),
      ],
      { fetchedAt: '2026-12-12T12:00:00Z' },
    );
    const base = evaluateCommitment(subject, f, clock, DEFAULT_FORECAST_CONFIG);
    const slipped = evaluateCommitment(
      subject,
      applyDelay(f, '10001', 28),
      clock,
      DEFAULT_FORECAST_CONFIG,
    );
    expect(base).toMatchObject({ status: 'ON_TRACK', slackDays: 16 });
    expect(slipped).toMatchObject({
      status: 'AT_RISK',
      forecastDate: '2027-02-12',
      slackDays: -12,
    });
  });
});
