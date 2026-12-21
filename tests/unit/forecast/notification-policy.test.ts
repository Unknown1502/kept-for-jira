import { describe, expect, it } from 'vitest';

import { notificationKind } from '../../../src/domain/forecast/notification-policy';
import type { EvaluationStatus } from '../../../src/domain/forecast/forecast.types';

const ALL: EvaluationStatus[] = [
  'ON_TRACK',
  'WATCH',
  'AT_RISK',
  'BREACHED',
  'UNPLANNED',
  'UNKNOWN',
  'DELIVERED',
];

describe('notification policy (the documented transition table)', () => {
  it.each([
    ['ON_TRACK', 'AT_RISK'],
    ['WATCH', 'AT_RISK'],
    ['AT_RISK', 'BREACHED'],
    ['ON_TRACK', 'BREACHED'],
    ['UNKNOWN', 'AT_RISK'],
    ['ON_TRACK', 'UNPLANNED'],
  ] as const)('%s -> %s is WORSENED', (from, to) => {
    expect(notificationKind(from, to)).toBe('WORSENED');
  });

  it.each([
    ['AT_RISK', 'ON_TRACK'],
    ['BREACHED', 'WATCH'],
    ['AT_RISK', 'DELIVERED'],
    ['UNPLANNED', 'ON_TRACK'],
  ] as const)('%s -> %s is RECOVERED', (from, to) => {
    expect(notificationKind(from, to)).toBe('RECOVERED');
  });

  it('a change TO Unknown never posts a comment, from any status (ADR 0021)', () => {
    // Whatever the reason (permission lost, no usable dates, no linked work, or a transient Jira
    // failure): the ledger, Protection Center and detail page already say so and what to do.
    for (const from of ALL.filter((s) => s !== 'UNKNOWN')) {
      expect(notificationKind(from, 'UNKNOWN')).toBeNull();
    }
  });

  it('leaving UNKNOWN for a healthy status, or staying UNKNOWN, is silent', () => {
    expect(notificationKind('ON_TRACK', 'UNKNOWN')).toBeNull();
    expect(notificationKind('UNKNOWN', 'ON_TRACK')).toBeNull();
    expect(notificationKind('UNKNOWN', 'UNKNOWN')).toBeNull();
  });

  it('no transition, no notification, for every status', () => {
    for (const s of ALL) expect(notificationKind(s, s)).toBeNull();
  });

  it('ON_TRACK -> WATCH and WATCH -> ON_TRACK are silent (margin noise)', () => {
    expect(notificationKind('ON_TRACK', 'WATCH')).toBeNull();
    expect(notificationKind('WATCH', 'ON_TRACK')).toBeNull();
  });

  it('is total: every pair returns a defined answer without throwing', () => {
    for (const a of ALL)
      for (const b of ALL)
        expect([null, 'WORSENED', 'RECOVERED']).toContain(notificationKind(a, b));
  });
});
