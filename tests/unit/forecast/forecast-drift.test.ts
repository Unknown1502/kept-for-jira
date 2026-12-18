import { describe, expect, it } from 'vitest';

import { analyseDrift } from '../../../src/domain/forecast/forecast-drift';
import type { DriftPoint } from '../../../src/domain/forecast/forecast-drift';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';
import { dateOnly, instant } from '../../helpers/builders';

let n = 0;
function point(
  day: string,
  forecast: string | null,
  status: EvaluationStatus = 'ON_TRACK',
  clamped = false,
): DriftPoint {
  n += 1;
  return {
    at: instant(`${day}T${String(10 + (n % 10)).padStart(2, '0')}:00:00Z`),
    forecastDate: forecast === null ? null : dateOnly(forecast),
    status,
    clamped,
  };
}

describe('forecast drift: only stored evaluations, nothing invented', () => {
  it('no evaluations at all is NO_HISTORY, with no baseline and no counts to show', () => {
    const d = analyseDrift([]);
    expect(d).toMatchObject({
      state: 'NO_HISTORY',
      evaluationRuns: 0,
      forecastRuns: 0,
      baseline: null,
      latest: null,
      revisions: 0,
      netDays: null,
      changes: [],
      riskChanges: [],
    });
  });

  it('evaluations that never produced a forecast are still NO_HISTORY (nothing to measure)', () => {
    const d = analyseDrift([
      point('2027-01-02', null, 'UNKNOWN'),
      point('2027-01-03', null, 'UNPLANNED'),
    ]);
    expect(d.state).toBe('NO_HISTORY');
    expect(d.evaluationRuns).toBe(2);
    expect(d.forecastRuns).toBe(0);
  });

  it('one forecast is a baseline only: zero revisions, no net movement claimed', () => {
    const d = analyseDrift([point('2027-01-02', '2027-01-20')]);
    expect(d.state).toBe('BASELINE_ONLY');
    expect(d.baseline?.forecastDate).toBe('2027-01-20');
    expect(d.latest).toEqual(d.baseline);
    expect(d.revisions).toBe(0);
    expect(d.netDays).toBeNull();
  });

  it('repeated evaluations with the same date are runs, not forecast changes', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20'),
      point('2027-01-03', '2027-01-20'),
      point('2027-01-04', '2027-01-20'),
    ]);
    expect(d.state).toBe('TRACKED');
    expect(d.evaluationRuns).toBe(3);
    expect(d.forecastRuns).toBe(3);
    expect(d.revisions).toBe(0);
    expect(d.changes).toEqual([]);
    expect(d.netDays).toBe(0);
  });

  it('counts real date changes and measures net, forward and backward movement', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20'),
      point('2027-01-05', '2027-01-27'), // +7
      point('2027-01-06', '2027-01-27'), // same
      point('2027-01-09', '2027-02-07'), // +11
      point('2027-01-12', '2027-02-03'), // -4
    ]);
    expect(d.revisions).toBe(3);
    expect(d.changes.map((c) => c.days)).toEqual([7, 11, -4]);
    expect(d.forwardDays).toBe(18);
    expect(d.backwardDays).toBe(4);
    expect(d.netDays).toBe(14);
    expect(d.baseline?.forecastDate).toBe('2027-01-20');
    expect(d.latest?.forecastDate).toBe('2027-02-03');
    expect(d.changes[0]).toMatchObject({ from: '2027-01-20', to: '2027-01-27', kind: 'REVISED' });
  });

  it('negative drift: a forecast that improved reports a negative net', () => {
    const d = analyseDrift([point('2027-01-02', '2027-02-10'), point('2027-01-05', '2027-01-25')]);
    expect(d.netDays).toBe(-16);
    expect(d.forwardDays).toBe(0);
    expect(d.backwardDays).toBe(16);
  });

  it('a forecast that moved and came back has changes but zero net', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20'),
      point('2027-01-05', '2027-01-30'),
      point('2027-01-08', '2027-01-20'),
    ]);
    expect(d.revisions).toBe(2);
    expect(d.netDays).toBe(0);
  });

  it('an evaluation without a forecast in between does not hide or invent a change', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20'),
      point('2027-01-03', null, 'UNKNOWN'),
      point('2027-01-04', '2027-01-20'),
    ]);
    expect(d.revisions).toBe(0);
    expect(d.forecastRuns).toBe(2);
    expect(d.evaluationRuns).toBe(3);
    // but the loss and recovery of evidence is a risk-state change
    expect(d.riskChanges.map((r) => `${r.from}>${r.to}`)).toEqual([
      'ON_TRACK>UNKNOWN',
      'UNKNOWN>ON_TRACK',
    ]);
  });

  it('a risk change with no date change is reported as a risk change only', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20', 'ON_TRACK'),
      point('2027-01-03', '2027-01-20', 'WATCH'),
    ]);
    expect(d.revisions).toBe(0);
    expect(d.riskChanges).toEqual([expect.objectContaining({ from: 'ON_TRACK', to: 'WATCH' })]);
  });

  it('a delivered evaluation is not a forecast: delivery never reads as the forecast moving earlier', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20', 'ON_TRACK'),
      point('2027-01-10', '2027-01-08', 'DELIVERED'),
    ]);
    expect(d.state).toBe('BASELINE_ONLY');
    expect(d.revisions).toBe(0);
    expect(d.riskChanges.map((r) => r.to)).toEqual(['DELIVERED']);
  });

  it('a forecast that only follows today because the planned date passed is a slide, not a revision', () => {
    const d = analyseDrift([
      point('2027-01-02', '2027-01-20'),
      point('2027-01-21', '2027-01-21', 'AT_RISK', true),
      point('2027-01-22', '2027-01-22', 'AT_RISK', true),
    ]);
    expect(d.revisions).toBe(0);
    expect(d.slides).toBe(2);
    expect(d.changes.map((c) => c.kind)).toEqual(['OVERDUE_SLIDE', 'OVERDUE_SLIDE']);
    expect(d.netDays).toBe(2); // the net is still the plain fact: latest minus baseline
    expect(d.forwardDays).toBe(0);
  });

  it('is independent of the order the rows arrive in', () => {
    const a = point('2027-01-02', '2027-01-20');
    const b = point('2027-01-05', '2027-01-27');
    const c = point('2027-01-09', '2027-02-07');
    expect(analyseDrift([c, a, b])).toEqual(analyseDrift([a, b, c]));
  });

  it('does not change its input and is deterministic', () => {
    const input = [point('2027-01-02', '2027-01-20'), point('2027-01-05', '2027-01-27')];
    const before = JSON.stringify(input);
    expect(analyseDrift(input)).toEqual(analyseDrift(input));
    expect(JSON.stringify(input)).toBe(before);
  });

  it('records when the latest evaluation ran', () => {
    const last = point('2027-01-09', '2027-02-07');
    const d = analyseDrift([point('2027-01-02', '2027-01-20'), last]);
    expect(d.latestEvaluatedAt).toBe(last.at);
  });
});
