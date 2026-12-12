import { describe, expect, it } from 'vitest';

import { notificationKind } from '../../../src/domain/forecast/notification-policy';
import type { EvaluationStatus, UnknownReason } from '../../../src/domain/forecast/forecast.types';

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
    expect(notificationKind(from, to, null)).toBe('WORSENED');
  });

  it.each([
    ['AT_RISK', 'ON_TRACK'],
    ['BREACHED', 'WATCH'],
    ['AT_RISK', 'DELIVERED'],
    ['UNPLANNED', 'ON_TRACK'],
  ] as const)('%s -> %s is RECOVERED', (from, to) => {
    expect(notificationKind(from, to, null)).toBe('RECOVERED');
  });

  it.each(['PERMISSION_DENIED', 'INSUFFICIENT_EVIDENCE', 'NO_LINKED_WORK'] as const)(
    'a known status turning UNKNOWN because of %s notifies (needs a human)',
    (reason) => {
      expect(notificationKind('ON_TRACK', 'UNKNOWN', reason)).toBe('UNVERIFIED');
    },
  );

  it.each([
    'FETCH_FAILED',
    'RATE_LIMITED',
    'STALE_DATA',
    'MALFORMED_DATA',
    'PARTIAL_DATA',
  ] as UnknownReason[])(
    'transient UNKNOWN (%s) never notifies: an outage must not page every owner',
    (reason) => {
      expect(notificationKind('ON_TRACK', 'UNKNOWN', reason)).toBeNull();
      expect(notificationKind('AT_RISK', 'UNKNOWN', reason)).toBeNull();
    },
  );

  it('UNKNOWN without a reason, and leaving UNKNOWN for a healthy status, are silent', () => {
    expect(notificationKind('ON_TRACK', 'UNKNOWN', null)).toBeNull();
    expect(notificationKind('UNKNOWN', 'ON_TRACK', null)).toBeNull();
    expect(notificationKind('UNKNOWN', 'UNKNOWN', 'PERMISSION_DENIED')).toBeNull();
  });

  it('no transition, no notification, for every status', () => {
    for (const s of ALL) expect(notificationKind(s, s, 'PERMISSION_DENIED')).toBeNull();
  });

  it('ON_TRACK -> WATCH and WATCH -> ON_TRACK are silent (margin noise)', () => {
    expect(notificationKind('ON_TRACK', 'WATCH', null)).toBeNull();
    expect(notificationKind('WATCH', 'ON_TRACK', null)).toBeNull();
  });

  it('is total: every pair returns a defined answer without throwing', () => {
    for (const a of ALL)
      for (const b of ALL)
        expect([null, 'WORSENED', 'UNVERIFIED', 'RECOVERED']).toContain(
          notificationKind(a, b, null),
        );
  });
});
