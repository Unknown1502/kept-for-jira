import { describe, expect, it } from 'vitest';

import { DEFAULT_FORECAST_CONFIG } from '../../../src/domain/forecast/forecast.types';
import { evaluate } from '../../../src/domain/forecast/evaluation-outcome';
import type { EvaluateInput } from '../../../src/domain/forecast/evaluation-outcome';
import {
  clockOn,
  doneIssue,
  facts,
  issue,
  unavailableIssue,
  version,
} from '../../helpers/builders';
import { commitmentIn } from '../../helpers/commitments';

const clock = clockOn('2026-12-12');
const fresh = { fetchedAt: '2026-12-12T12:00:00Z' };

function run(overrides: Partial<EvaluateInput> & Pick<EvaluateInput, 'facts'>) {
  const result = evaluate({
    commitment: commitmentIn('ACTIVE', { dueDate: '2027-01-31' }),
    clock,
    config: DEFAULT_FORECAST_CONFIG,
    ...overrides,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('evaluate(): auditable outcome of the single engine', () => {
  it('normal commitment: ON_TRACK with reason codes, plain explanation and no action', () => {
    const o = run({
      previousStatus: 'UNKNOWN',
      facts: facts([issue({ fixVersions: [version('4.2', '2027-01-15')] })], fresh),
    });
    expect(o.newStatus).toBe('ON_TRACK');
    expect(o.previousStatus).toBe('UNKNOWN');
    expect(o.statusChanged).toBe(true);
    expect(o.reasonCodes).toContain('FORECAST_WITHIN_DUE_DATE');
    expect(o.reasonCodes).toContain('FORECAST_FROM_EXPLICIT_DATES');
    expect(o.riskClassification).toBe('NONE');
    expect(o.requiredNextAction).toBe('NONE');
    expect(o.explanation).toContain('16 day(s) ahead of 2027-01-31');
  });

  it('upcoming deadline with thin slack is WATCH and asks to monitor', () => {
    const o = run({ facts: facts([issue({ dueDate: '2027-01-28' })], fresh) });
    expect(o.newStatus).toBe('WATCH');
    expect(o.requiredNextAction).toBe('MONITOR');
    expect(o.riskClassification).toBe('ELEVATED');
  });

  it('delivery date slips: AT_RISK, FORECAST_SLIPPED against the previous forecast', () => {
    const o = run({
      previousStatus: 'ON_TRACK',
      previousForecastDate: '2027-01-15' as never,
      facts: facts([issue({ fixVersions: [version('4.2', '2027-02-12')] })], fresh),
    });
    expect(o.newStatus).toBe('AT_RISK');
    expect(o.reasonCodes).toEqual(
      expect.arrayContaining(['FORECAST_AFTER_DUE_DATE', 'FORECAST_SLIPPED', 'NEWLY_EVALUATED']),
    );
    expect(o.slackDays).toBe(-12);
    expect(o.explanation).toContain('by 12 day(s)');
    expect(o.explanation).toContain('(was ON_TRACK)');
    expect(o.requiredNextAction).toBe('REVIEW_PLAN_OR_RENEGOTIATE');
  });

  it('a forecast that moves earlier is reported as FORECAST_IMPROVED', () => {
    const o = run({
      previousForecastDate: '2027-02-12' as never,
      facts: facts([issue({ fixVersions: [version('4.2', '2027-01-15')] })], fresh),
    });
    expect(o.reasonCodes).toContain('FORECAST_IMPROVED');
  });

  it('past due and undelivered is BREACHED, distinct from AT_RISK', () => {
    const o = run({
      commitment: commitmentIn('ACTIVE', { dueDate: '2026-12-10' }),
      facts: facts([issue({ dueDate: '2026-12-20' })], fresh),
    });
    expect(o.newStatus).toBe('BREACHED');
    expect(o.reasonCodes[0]).toBe('PAST_DUE_UNDELIVERED');
    expect(o.requiredNextAction).toBe('RESOLVE_BREACH');
  });

  it('no linked work and due soon is UNPLANNED', () => {
    const o = run({
      facts: facts([], fresh),
      commitment: commitmentIn('ACTIVE', { dueDate: '2027-02-15' }),
    });
    expect(o.newStatus).toBe('UNPLANNED');
    expect(o.requiredNextAction).toBe('LINK_WORK_OR_RENEGOTIATE');
  });

  it('all primary work done is DELIVERED and asks for customer acceptance, never FULFILLED', () => {
    const o = run({ facts: facts([doneIssue('2026-12-11')], fresh) });
    expect(o.newStatus).toBe('DELIVERED');
    expect(o.deliveredOn).toBe('2026-12-11');
    expect(o.requiredNextAction).toBe('REQUEST_CUSTOMER_ACCEPTANCE');
    expect(o.riskClassification).toBe('COMPLETE');
  });

  it('missing delivery dates are UNKNOWN (never healthy) and ask for dates', () => {
    const o = run({ facts: facts([issue()], fresh) });
    expect(o.newStatus).toBe('UNKNOWN');
    expect(o.reasonCodes[0]).toBe('UNKNOWN_INSUFFICIENT_EVIDENCE');
    expect(o.requiredNextAction).toBe('ADD_DATES_TO_LINKED_WORK');
    expect(o.riskClassification).toBe('UNVERIFIED');
  });

  it('a missing Jira issue (not found) is UNKNOWN / PARTIAL_DATA, not ON_TRACK', () => {
    const o = run({ facts: facts([unavailableIssue('NOT_FOUND')], fresh) });
    expect(o.newStatus).toBe('UNKNOWN');
    expect(o.reasonCodes[0]).toBe('UNKNOWN_PARTIAL_DATA');
  });

  it('an inaccessible Jira resource is UNKNOWN / PERMISSION_DENIED', () => {
    const o = run({ facts: facts([unavailableIssue('PERMISSION_DENIED')], fresh) });
    expect(o.newStatus).toBe('UNKNOWN');
    expect(o.reasonCodes[0]).toBe('UNKNOWN_PERMISSION_DENIED');
  });

  it('a failed fetch and stale facts are UNKNOWN with distinct codes', () => {
    const failed = run({
      facts: { outcome: 'UNAVAILABLE', fetchedAt: clock.now, reason: 'FETCH_FAILED', detail: 'x' },
    });
    expect(failed.reasonCodes[0]).toBe('UNKNOWN_FETCH_FAILED');
    const stale = run({
      facts: facts([issue({ dueDate: '2027-01-10' })], { fetchedAt: '2026-12-12T11:00:00Z' }),
    });
    expect(stale.newStatus).toBe('UNKNOWN');
    expect(stale.reasonCodes[0]).toBe('UNKNOWN_STALE_DATA');
  });

  it('an unchanged status is reported as STATUS_UNCHANGED with statusChanged=false', () => {
    const o = run({
      previousStatus: 'ON_TRACK',
      facts: facts([issue({ dueDate: '2027-01-10' })], fresh),
    });
    expect(o.statusChanged).toBe(false);
    expect(o.reasonCodes).toContain('STATUS_UNCHANGED');
  });

  it('refuses to evaluate a commitment that is not open (waived, fulfilled, draft)', () => {
    for (const state of ['WAIVED', 'FULFILLED', 'DRAFT'] as const) {
      const r = evaluate({
        commitment: commitmentIn(state),
        facts: facts([], fresh),
        clock,
        config: DEFAULT_FORECAST_CONFIG,
      });
      expect(r.ok).toBe(false);
    }
  });
});
