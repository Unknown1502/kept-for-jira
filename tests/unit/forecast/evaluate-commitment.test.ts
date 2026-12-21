import { describe, expect, it } from 'vitest';

import { evaluateCommitment } from '../../../src/domain/forecast/evaluate-commitment';
import { DEFAULT_FORECAST_CONFIG } from '../../../src/domain/forecast/forecast.types';
import type {
  DeliveryFacts,
  EvaluationSubject,
  ForecastConfig,
  UnknownReason,
} from '../../../src/domain/forecast/forecast.types';
import { addDays, daysBetween } from '../../../src/domain/shared/dates';
import {
  child,
  clockOn,
  dateOnly,
  doneIssue,
  facts,
  instant,
  issue,
  throughput,
  unavailableIssue,
  version,
} from '../../helpers/builders';

const TODAY = '2026-06-01';
const DUE = '2026-09-01';
const clock = clockOn(TODAY);
const subject: EvaluationSubject = { dueDate: dateOnly(DUE), graceDays: 0 };
const fixedSeed: ForecastConfig = { ...DEFAULT_FORECAST_CONFIG, seed: 1 };

function evaluate(
  deliveryFacts: DeliveryFacts,
  overrides: {
    subject?: Partial<EvaluationSubject>;
    config?: Partial<ForecastConfig>;
    today?: string;
  } = {},
) {
  // Moving "today" must not accidentally make the (default-stamped) facts stale: keep them fresh.
  const defaultFetchedAt = instant('2026-06-01T12:00:00Z');
  const freshFacts: DeliveryFacts =
    overrides.today !== undefined &&
    deliveryFacts.outcome === 'AVAILABLE' &&
    deliveryFacts.fetchedAt === defaultFetchedAt
      ? { ...deliveryFacts, fetchedAt: instant(`${overrides.today}T12:00:00Z`) }
      : deliveryFacts;
  return evaluateCommitment(
    { ...subject, ...overrides.subject },
    freshFacts,
    overrides.today === undefined ? clock : clockOn(overrides.today),
    { ...fixedSeed, ...overrides.config },
  );
}

describe('evidence failures are UNKNOWN, never green', () => {
  it.each<UnknownReason>([
    'FETCH_FAILED',
    'PERMISSION_DENIED',
    'RATE_LIMITED',
    'MALFORMED_DATA',
    'STALE_DATA',
  ])('carries the %s reason from an unavailable fetch', (reason) => {
    const e = evaluate({
      outcome: 'UNAVAILABLE',
      fetchedAt: instant('2026-06-01T12:00:00Z'),
      reason,
      detail: 'Jira returned an error.',
    });
    expect(e.status).toBe('UNKNOWN');
    expect(e.unknownReason).toBe(reason);
    expect(e.unknownDetail).toBe('Jira returned an error.');
    expect(e.method).toBe('NONE');
    expect(e.forecastDate).toBeNull();
    expect(e.slackDays).toBeNull();
  });

  it('is UNKNOWN even when the due date has long passed: we cannot know it was not delivered', () => {
    const e = evaluate(
      {
        outcome: 'UNAVAILABLE',
        fetchedAt: instant('2026-06-01T12:00:00Z'),
        reason: 'FETCH_FAILED',
        detail: 'x',
      },
      { today: '2027-03-01' },
    );
    expect(e.status).toBe('UNKNOWN');
  });

  it('treats facts older than the max age as stale (boundary: exactly 15 minutes is still fresh)', () => {
    const issues = [issue({ dueDate: '2026-07-01' })];
    expect(evaluate(facts(issues, { fetchedAt: '2026-06-01T11:45:00Z' })).status).toBe('ON_TRACK');
    const stale = evaluate(facts(issues, { fetchedAt: '2026-06-01T11:44:59Z' }));
    expect(stale.status).toBe('UNKNOWN');
    expect(stale.unknownReason).toBe('STALE_DATA');
  });

  it.each([
    ['PERMISSION_DENIED', 'PERMISSION_DENIED'],
    ['NOT_FOUND', 'PARTIAL_DATA'],
    ['FETCH_FAILED', 'FETCH_FAILED'],
    ['RATE_LIMITED', 'RATE_LIMITED'],
  ] as const)(
    'a primary issue that is %s makes the evaluation UNKNOWN/%s',
    (issueReason, expected) => {
      // Even though the other primary issue is done, we cannot claim delivery without seeing them all.
      const e = evaluate(facts([doneIssue('2026-05-20'), unavailableIssue(issueReason)]));
      expect(e.status).toBe('UNKNOWN');
      expect(e.unknownReason).toBe(expected);
    },
  );

  it('ignores an unavailable SUPPORTING issue (it cannot change the promise status)', () => {
    const e = evaluate(
      facts([
        issue({ dueDate: '2026-07-01' }),
        unavailableIssue('PERMISSION_DENIED', 'SUPPORTING'),
      ]),
    );
    expect(e.status).toBe('ON_TRACK');
  });

  it('is UNKNOWN/PARTIAL_DATA when an open primary issue has a truncated child list', () => {
    // Missing children could carry later dates, so any forecast would be falsely optimistic.
    const e = evaluate(
      facts([issue({ dueDate: '2026-07-01', openChildCount: 600, childrenTruncated: true })]),
    );
    expect(e.status).toBe('UNKNOWN');
    expect(e.unknownReason).toBe('PARTIAL_DATA');
  });

  it('does not penalise truncation on an issue that is already done', () => {
    const e = evaluate(facts([doneIssue('2026-05-20', { childrenTruncated: true })]));
    expect(e.status).toBe('DELIVERED');
  });

  it('is UNKNOWN/INSUFFICIENT_EVIDENCE when there is open work but nothing to forecast from', () => {
    const e = evaluate(facts([issue()]));
    expect(e.status).toBe('UNKNOWN');
    expect(e.unknownReason).toBe('INSUFFICIENT_EVIDENCE');
    expect(e.method).toBe('NONE');
  });
});

describe('no linked delivery work', () => {
  it('is UNPLANNED when due within 90 days and nothing is linked', () => {
    const e = evaluate(facts([]), { today: '2026-06-03' }); // 90 days before 2026-09-01
    expect(e.status).toBe('UNPLANNED');
  });

  it('is not UNPLANNED at 91 days out; it is UNKNOWN/NO_LINKED_WORK', () => {
    const e = evaluate(facts([]), { today: '2026-06-02' });
    expect(e.status).toBe('UNKNOWN');
    expect(e.unknownReason).toBe('NO_LINKED_WORK');
  });

  it('treats SUPPORTING-only links as no delivery work', () => {
    const e = evaluate(facts([issue({ role: 'SUPPORTING', dueDate: '2026-07-01' })]), {
      today: '2026-07-15',
    });
    expect(e.status).toBe('UNPLANNED');
  });

  it('is BREACHED, not UNPLANNED, once the due date plus grace has passed', () => {
    const e = evaluate(facts([]), { today: '2026-09-02' });
    expect(e.status).toBe('BREACHED');
  });
});

describe('delivery detection (DELIVERED is not FULFILLED)', () => {
  it('is DELIVERED when every primary issue is done, dated by the latest resolution', () => {
    const e = evaluate(
      facts([doneIssue('2026-05-10'), doneIssue('2026-05-28'), doneIssue('2026-05-02')]),
    );
    expect(e.status).toBe('DELIVERED');
    expect(e.method).toBe('DELIVERED');
    expect(e.deliveredOn).toBe('2026-05-28');
    expect(e.slackDays).toBe(daysBetween(dateOnly('2026-05-28'), dateOnly(DUE)));
  });

  it('reports a late delivery with negative slack but still DELIVERED (the work is done)', () => {
    const e = evaluate(facts([doneIssue('2026-09-20')]), { today: '2026-09-25' });
    expect(e.status).toBe('DELIVERED');
    expect(e.slackDays).toBe(-19);
  });

  it('is not delivered while any primary issue is open', () => {
    const e = evaluate(facts([doneIssue('2026-05-10'), issue({ dueDate: '2026-07-01' })]));
    expect(e.status).not.toBe('DELIVERED');
    expect(e.deliveredOn).toBeNull();
  });

  it('is not blocked by open SUPPORTING issues', () => {
    const e = evaluate(facts([doneIssue('2026-05-10'), issue({ role: 'SUPPORTING' })]));
    expect(e.status).toBe('DELIVERED');
  });

  it('tolerates a done issue with no resolution date (delivery date unknown, status unaffected)', () => {
    const e = evaluate(
      facts([doneIssue('2026-05-10'), { ...doneIssue('2026-05-10'), resolutionDate: null }]),
    );
    expect(e.status).toBe('DELIVERED');
    expect(e.deliveredOn).toBe('2026-05-10');
  });
});

describe('explicit-dates forecast (method EXPLICIT)', () => {
  const withDue = (d: string) => evaluate(facts([issue({ issueKey: 'KEPT-100', dueDate: d })]));

  it('ON_TRACK with comfortable slack', () => {
    const e = withDue('2026-08-01');
    expect(e.status).toBe('ON_TRACK');
    expect(e.method).toBe('EXPLICIT');
    expect(e.explicitForecast).toBe('2026-08-01');
    expect(e.forecastDate).toBe('2026-08-01');
    expect(e.slackDays).toBe(31);
    expect(e.forecastP50).toBeNull();
    expect(e.forecastP85).toBeNull();
    expect(e.snapshot.simulation).toBeNull();
    expect(e.drivers).toEqual([
      { issueKey: 'KEPT-100', kind: 'ISSUE_DUE_DATE', date: dateOnly('2026-08-01'), label: null },
    ]);
  });

  it('WATCH just inside the risk margin, ON_TRACK exactly at it', () => {
    expect(withDue('2026-08-26').status).toBe('WATCH'); // slack 6
    expect(withDue('2026-08-25').status).toBe('ON_TRACK'); // slack 7
  });

  it('AT_RISK as soon as the forecast passes the due date', () => {
    expect(withDue('2026-09-01').status).toBe('WATCH'); // slack 0
    const late = withDue('2026-09-02');
    expect(late.status).toBe('AT_RISK');
    expect(late.slackDays).toBe(-1);
  });

  it('uses the latest of due dates, unreleased fix versions and open-child sprint ends', () => {
    const e = evaluate(
      facts([
        issue({
          dueDate: '2026-07-01',
          fixVersions: [version('2.0', '2026-08-20'), version('1.0', '2026-12-31', true)],
          openChildCount: 2,
          openChildren: [
            child({ sprintEndDate: '2026-09-10' }),
            child({ sprintEndDate: '2026-07-05' }),
          ],
        }),
      ]),
    );
    expect(e.explicitForecast).toBe('2026-09-10');
    expect(e.status).toBe('AT_RISK');
  });

  it('ignores dates on done primary issues and on SUPPORTING issues', () => {
    const e = evaluate(
      facts([
        issue({ dueDate: '2026-07-01' }),
        doneIssue('2026-05-01', { dueDate: '2026-12-01' }),
        issue({ role: 'SUPPORTING', dueDate: '2027-01-01' }),
      ]),
    );
    expect(e.explicitForecast).toBe('2026-07-01');
  });

  it('cannot forecast completion in the past: explicit dates already behind us clamp to today', () => {
    const e = withDue('2026-05-01');
    expect(e.explicitForecast).toBe('2026-05-01');
    expect(e.forecastDate).toBe(TODAY);
    expect(e.slackDays).toBe(daysBetween(dateOnly(TODAY), dateOnly(DUE)));
    expect(e.snapshot.explicitDatesInPast).toBe(true);
  });
});

describe('throughput forecast (method THROUGHPUT)', () => {
  const steady = throughput([4, 4, 4, 4, 4, 4, 4, 4]);

  it('forecasts from remaining child issues and weekly throughput', () => {
    // 12 remaining items at 4/week => three weeks: 14 + ceil(7*4/4) = 21 days.
    const e = evaluate(facts([issue({ openChildCount: 12 })], { throughput: steady }));
    expect(e.method).toBe('THROUGHPUT');
    expect(e.forecastP50).toBe(addDays(dateOnly(TODAY), 21));
    expect(e.forecastP85).toBe(addDays(dateOnly(TODAY), 21));
    expect(e.forecastDate).toBe(e.forecastP85);
    expect(e.status).toBe('ON_TRACK');
    expect(e.snapshot.remainingItems).toBe(12);
    expect(e.snapshot.simulation).toMatchObject({ draws: 2000, seed: 1, usableWeeks: 8 });
  });

  it('counts an open issue with no open children as one remaining item', () => {
    const e = evaluate(facts([issue({ openChildCount: 0 })], { throughput: steady }));
    expect(e.snapshot.remainingItems).toBe(1);
    expect(e.forecastP85).toBe(addDays(dateOnly(TODAY), 2)); // ceil(7 * 1/4)
  });

  it('sums remaining work across all open primary issues', () => {
    const e = evaluate(
      facts([issue({ openChildCount: 5 }), issue({ openChildCount: 0 }), doneIssue('2026-05-01')], {
        throughput: steady,
      }),
    );
    expect(e.snapshot.remainingItems).toBe(6);
    expect(e.snapshot.openPrimaryLinks).toBe(2);
    expect(e.snapshot.primaryLinks).toBe(3);
  });

  it('flags AT_RISK when the P85 lands after the due date', () => {
    // 400 items at 4/week is ~100 weeks, well past a 3-month promise.
    const e = evaluate(facts([issue({ openChildCount: 400 })], { throughput: steady }));
    expect(e.status).toBe('AT_RISK');
    expect(e.slackDays).toBeLessThan(0);
  });

  it('refuses probabilistic forecasts with fewer than four usable weeks', () => {
    const e = evaluate(
      facts([issue({ openChildCount: 5 })], { throughput: throughput([4, 4, 4]) }),
    );
    expect(e.method).toBe('NONE');
    expect(e.status).toBe('UNKNOWN');
    expect(e.unknownReason).toBe('INSUFFICIENT_EVIDENCE');
    expect(e.forecastP50).toBeNull();
    expect(e.snapshot.simulation).toBeNull();
  });
});

describe('combined forecast: max(E, T85)', () => {
  // 10 remaining at 1/week => 9 full weeks + 7 days = 70 days => 2026-08-10.
  const slow = throughput([1, 1, 1, 1, 1, 1, 1, 1]);
  const t85 = '2026-08-10';

  it('uses E when E is later than T85', () => {
    const e = evaluate(
      facts([issue({ dueDate: '2026-08-20', openChildCount: 10 })], { throughput: slow }),
    );
    expect(e.method).toBe('COMBINED');
    expect(e.forecastP85).toBe(t85);
    expect(e.explicitForecast).toBe('2026-08-20');
    expect(e.forecastDate).toBe('2026-08-20');
  });

  it('uses T85 when T85 is later than E', () => {
    const e = evaluate(
      facts([issue({ dueDate: '2026-07-01', openChildCount: 10 })], { throughput: slow }),
    );
    expect(e.method).toBe('COMBINED');
    expect(e.forecastDate).toBe(t85);
  });

  it('falls back to explicit dates alone when history is too short', () => {
    const e = evaluate(
      facts([issue({ dueDate: '2026-08-01', openChildCount: 10 })], {
        throughput: throughput([1, 1]),
      }),
    );
    expect(e.method).toBe('EXPLICIT');
    expect(e.forecastDate).toBe('2026-08-01');
  });
});

describe('breach', () => {
  it('is BREACHED the day after due + grace when work is not delivered', () => {
    const open = facts([issue({ dueDate: '2026-12-01' })]);
    expect(evaluate(open, { today: '2026-09-01' }).status).toBe('AT_RISK');
    expect(evaluate(open, { today: '2026-09-02' }).status).toBe('BREACHED');
  });

  it('honours grace days', () => {
    const open = facts([issue({ dueDate: '2026-12-01' })]);
    const graced = { subject: { graceDays: 14 } };
    expect(evaluate(open, { ...graced, today: '2026-09-15' }).status).toBe('AT_RISK');
    expect(evaluate(open, { ...graced, today: '2026-09-16' }).status).toBe('BREACHED');
  });
});

describe('explainability and reproducibility', () => {
  const issues = () => [
    issue({ issueId: '1', issueKey: 'KEPT-1', dueDate: '2026-08-01', openChildCount: 6 }),
  ];

  it('stamps the evaluation with the supplied clock', () => {
    expect(evaluate(facts(issues())).evaluatedAt).toBe('2026-06-01T12:00:00.000Z');
  });

  it('is a pure function: identical inputs give a deeply equal evaluation', () => {
    const f = facts(issues(), { throughput: throughput([2, 3, 4, 5, 6, 7, 8, 9]) });
    const config = { config: { seed: null } };
    expect(evaluate(f, config)).toEqual(evaluate(f, config));
  });

  it('inputs_hash is identical for identical inputs and changes when an input changes', () => {
    const base = [issue({ issueId: '1', issueKey: 'KEPT-1', dueDate: '2026-08-01' })];
    const same = [issue({ issueId: '1', issueKey: 'KEPT-1', dueDate: '2026-08-01' })];
    const moved = [issue({ issueId: '1', issueKey: 'KEPT-1', dueDate: '2026-08-02' })];
    const h = (i: typeof base, options: Parameters<typeof facts>[1] = {}, today?: string) =>
      evaluate(facts(i, options), today === undefined ? {} : { today }).inputsHash;
    expect(h(base)).toBe(h(same));
    expect(h(base)).toBe(h(same, { fetchedAt: '2026-06-01T11:58:00Z' }));
    expect(h(base)).not.toBe(h(moved));
    expect(h(base)).not.toBe(h(same, {}, '2026-06-02'));
  });

  it('inputs_hash ignores the exact resolution instant, which only the gap hold reads (ADR 0022)', () => {
    const done = (resolvedAt?: string) =>
      doneIssue('2026-12-19', {
        issueId: '1',
        issueKey: 'KEPT-1',
        ...(resolvedAt === undefined ? {} : { resolvedAt }),
      });
    const h = (i: ReturnType<typeof done>) => evaluate(facts([i])).inputsHash;
    expect(h(done())).toBe(h(done('2026-12-19T08:35:09.000Z')));
    expect(h(done('2026-12-19T08:35:09.000Z'))).toBe(h(done('2026-12-19T23:59:59.000Z')));
  });

  it('inputs_hash does not depend on the order issues are returned in', () => {
    const one = issue({ issueId: '1', issueKey: 'KEPT-1', dueDate: '2026-08-01' });
    const two = issue({ issueId: '2', issueKey: 'KEPT-2', dueDate: '2026-08-05' });
    expect(evaluate(facts([one, two])).inputsHash).toBe(evaluate(facts([two, one])).inputsHash);
  });

  it('records the seed used so a simulation can be replayed', () => {
    const f = facts([issue({ openChildCount: 8 })], { throughput: throughput([2, 3, 4, 5]) });
    expect(evaluate(f, { config: { seed: 777 } }).snapshot.simulation?.seed).toBe(777);
    const derived = evaluate(f, { config: { seed: null } }).snapshot.simulation?.seed;
    expect(derived).toBeTypeOf('number');
    expect(evaluate(f, { config: { seed: null } }).snapshot.simulation?.seed).toBe(derived);
  });

  it('never leaks ARR or free text into the snapshot (compact, safe by construction)', () => {
    const e = evaluate(facts(issues()));
    const json = JSON.stringify(e);
    expect(json).not.toMatch(/arr/i);
    expect(json).not.toMatch(/summary|description|comment/i);
  });
});
