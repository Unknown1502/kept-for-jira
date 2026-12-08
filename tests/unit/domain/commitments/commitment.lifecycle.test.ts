import { describe, expect, it } from 'vitest';

import { LIFECYCLE_STATES } from '../../../../src/domain/commitments/commitment.entity';
import type { LifecycleState } from '../../../../src/domain/commitments/commitment.entity';
import {
  LIFECYCLE_EVENT_TYPES,
  transition,
} from '../../../../src/domain/commitments/commitment.lifecycle';
import type { LifecycleEvent } from '../../../../src/domain/commitments/commitment.lifecycle';
import { ACTOR, LATER, commitmentIn } from '../../../helpers/commitments';

function event(type: LifecycleEvent['type']): LifecycleEvent {
  const base = { actor: ACTOR, at: LATER };
  switch (type) {
    case 'WAIVE':
      return { type, ...base, reason: 'Customer agreed to drop the requirement.' };
    case 'ALTERNATIVE_CONFIRMATION':
      return { type, ...base, reason: 'Signed off in writing by the customer sponsor.' };
    default:
      return { type, ...base };
  }
}

/** The complete, intended state machine. Anything not listed here must be rejected. */
const ALLOWED: Record<string, { to: LifecycleState; audit: string }> = {
  'DRAFT|ACTIVATE': { to: 'ACTIVE', audit: 'COMMITMENT_ACTIVATED' },
  'DRAFT|WAIVE': { to: 'WAIVED', audit: 'COMMITMENT_WAIVED' },
  'ACTIVE|DELIVERY_DETECTED': { to: 'DELIVERED_PENDING_ACCEPTANCE', audit: 'DELIVERY_DETECTED' },
  'ACTIVE|WAIVE': { to: 'WAIVED', audit: 'COMMITMENT_WAIVED' },
  'DELIVERED_PENDING_ACCEPTANCE|CUSTOMER_CONFIRMED': {
    to: 'FULFILLED',
    audit: 'CUSTOMER_CONFIRMED',
  },
  'DELIVERED_PENDING_ACCEPTANCE|ALTERNATIVE_CONFIRMATION': {
    to: 'FULFILLED',
    audit: 'ALTERNATIVE_CONFIRMATION',
  },
  'DELIVERED_PENDING_ACCEPTANCE|GAP_REPORTED': { to: 'ACTIVE', audit: 'GAP_REPORTED' },
  'DELIVERED_PENDING_ACCEPTANCE|DELIVERY_REVOKED': { to: 'ACTIVE', audit: 'DELIVERY_REVOKED' },
  'DELIVERED_PENDING_ACCEPTANCE|WAIVE': { to: 'WAIVED', audit: 'COMMITMENT_WAIVED' },
};

describe('lifecycle state machine: exhaustive matrix', () => {
  for (const from of LIFECYCLE_STATES) {
    for (const type of LIFECYCLE_EVENT_TYPES) {
      const key = `${from}|${type}`;
      const expected = ALLOWED[key];
      if (expected) {
        it(`${from} --${type}--> ${expected.to}`, () => {
          const r = transition(commitmentIn(from), event(type));
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.value.commitment.lifecycleState).toBe(expected.to);
          expect(r.value.auditType).toBe(expected.audit);
          expect(r.value.commitment.rowVersion).toBe(2);
          expect(r.value.commitment.updatedBy).toBe(ACTOR);
          expect(r.value.commitment.updatedAt).toBe(LATER);
        });
      } else {
        it(`${from} --${type}--> FORBIDDEN`, () => {
          const c = commitmentIn(from);
          const r = transition(c, event(type));
          expect(r.ok).toBe(false);
          if (r.ok) return;
          expect(r.error.code).toBe('INVALID_TRANSITION');
          expect(r.error.context).toMatchObject({ from, event: type });
        });
      }
    }
  }
});

describe('lifecycle side effects', () => {
  it('ACTIVATE stamps activatedAt', () => {
    const r = transition(commitmentIn('DRAFT'), event('ACTIVATE'));
    expect(r.ok && r.value.commitment.activatedAt).toBe(LATER);
  });

  it('a gap report starts a new delivery cycle, so the next delivery gets a fresh acceptance request', () => {
    const r = transition(commitmentIn('DELIVERED_PENDING_ACCEPTANCE'), event('GAP_REPORTED'));
    expect(r.ok && r.value.commitment.deliveryCycle).toBe(2);
  });

  it('a revoked delivery also starts a new cycle (the open request is superseded)', () => {
    const r = transition(commitmentIn('DELIVERED_PENDING_ACCEPTANCE'), event('DELIVERY_REVOKED'));
    expect(r.ok && r.value.commitment.deliveryCycle).toBe(2);
  });

  it('returning to ACTIVE clears the cached DELIVERED risk status so it cannot show stale green', () => {
    const delivered = {
      ...commitmentIn('DELIVERED_PENDING_ACCEPTANCE'),
      riskStatus: 'DELIVERED' as const,
    };
    const r = transition(delivered, event('GAP_REPORTED'));
    expect(r.ok && r.value.commitment.riskStatus).toBe('UNKNOWN');
  });

  it('fulfilment never changes the delivery cycle', () => {
    const r = transition(commitmentIn('DELIVERED_PENDING_ACCEPTANCE'), event('CUSTOMER_CONFIRMED'));
    expect(r.ok && r.value.commitment.deliveryCycle).toBe(1);
  });

  it('returns before/after lifecycle states for the audit log', () => {
    const r = transition(commitmentIn('ACTIVE'), event('WAIVE'));
    expect(r.ok && r.value.before).toEqual({ lifecycleState: 'ACTIVE' });
    expect(r.ok && r.value.after).toMatchObject({ lifecycleState: 'WAIVED' });
  });

  it('does not mutate the input commitment', () => {
    const c = commitmentIn('ACTIVE');
    const snapshot = JSON.stringify(c);
    transition(c, event('WAIVE'));
    expect(JSON.stringify(c)).toBe(snapshot);
  });
});

describe('governed transitions require an explicit reason', () => {
  it.each(['WAIVE', 'ALTERNATIVE_CONFIRMATION'] as const)(
    '%s without a reason is rejected',
    (type) => {
      const from: LifecycleState = type === 'WAIVE' ? 'ACTIVE' : 'DELIVERED_PENDING_ACCEPTANCE';
      for (const reason of ['', '   ', '\n\t']) {
        const r = transition(commitmentIn(from), { type, actor: ACTOR, at: LATER, reason });
        expect(r.ok).toBe(false);
        expect(!r.ok && r.error.code).toBe('REASON_REQUIRED');
      }
    },
  );

  it('rejects an over-long reason rather than silently truncating the audit trail', () => {
    const r = transition(commitmentIn('ACTIVE'), {
      type: 'WAIVE',
      actor: ACTOR,
      at: LATER,
      reason: 'x'.repeat(1001),
    });
    expect(r.ok).toBe(false);
  });

  it('records the waiver reason, actor and timestamp in the audit "after" payload', () => {
    const r = transition(commitmentIn('ACTIVE'), event('WAIVE'));
    expect(r.ok && r.value.after).toMatchObject({
      lifecycleState: 'WAIVED',
      reason: 'Customer agreed to drop the requirement.',
    });
  });
});

describe('jira Done alone can never fulfil a commitment', () => {
  it('has no event that moves ACTIVE straight to FULFILLED', () => {
    for (const type of LIFECYCLE_EVENT_TYPES) {
      const r = transition(commitmentIn('ACTIVE'), event(type));
      if (r.ok) expect(r.value.commitment.lifecycleState).not.toBe('FULFILLED');
    }
  });

  it('only DELIVERED_PENDING_ACCEPTANCE can reach FULFILLED', () => {
    for (const from of LIFECYCLE_STATES) {
      for (const type of LIFECYCLE_EVENT_TYPES) {
        const r = transition(commitmentIn(from), event(type));
        if (r.ok && r.value.commitment.lifecycleState === 'FULFILLED') {
          expect(from).toBe('DELIVERED_PENDING_ACCEPTANCE');
        }
      }
    }
  });
});
