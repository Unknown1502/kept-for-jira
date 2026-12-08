import type { AuditEventType } from '../audit/audit-event';
import type { IsoInstant } from '../shared/dates';
import { validationError } from '../shared/domain-error';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { Commitment, LifecycleState } from './commitment.entity';
import { invalidTransition, reasonRequired } from './commitment.errors';

export const LIFECYCLE_EVENT_TYPES = [
  'ACTIVATE',
  'DELIVERY_DETECTED',
  'DELIVERY_REVOKED',
  'CUSTOMER_CONFIRMED',
  'ALTERNATIVE_CONFIRMATION',
  'GAP_REPORTED',
  'WAIVE',
] as const;

interface EventBase {
  /** Atlassian account id, or a `system:` actor for automated transitions. */
  readonly actor: string;
  readonly at: IsoInstant;
}

export type LifecycleEvent =
  | (EventBase & { readonly type: 'ACTIVATE' })
  | (EventBase & { readonly type: 'DELIVERY_DETECTED' })
  | (EventBase & { readonly type: 'DELIVERY_REVOKED' })
  | (EventBase & { readonly type: 'CUSTOMER_CONFIRMED' })
  | (EventBase & { readonly type: 'GAP_REPORTED' })
  /** Governed alternative to customer confirmation; authorisation is enforced by the use case. */
  | (EventBase & { readonly type: 'ALTERNATIVE_CONFIRMATION'; readonly reason: string })
  | (EventBase & { readonly type: 'WAIVE'; readonly reason: string });

type EventType = LifecycleEvent['type'];

interface Rule {
  readonly to: LifecycleState;
  readonly audit: AuditEventType;
  /** Returning to ACTIVE starts a new delivery cycle and invalidates the cached DELIVERED status. */
  readonly restartsDelivery?: true;
  readonly requiresReason?: true;
}

/**
 * The complete state machine. A (state, event) pair that is not listed is forbidden: there is no
 * implicit fallthrough. Terminal states (FULFILLED, WAIVED) have no outgoing transitions.
 * Notably nothing reaches FULFILLED from ACTIVE: Jira `Done` can never fulfil a promise.
 */
const TRANSITIONS: Readonly<Record<LifecycleState, Partial<Record<EventType, Rule>>>> = {
  DRAFT: {
    ACTIVATE: { to: 'ACTIVE', audit: 'COMMITMENT_ACTIVATED' },
    WAIVE: { to: 'WAIVED', audit: 'COMMITMENT_WAIVED', requiresReason: true },
  },
  ACTIVE: {
    DELIVERY_DETECTED: { to: 'DELIVERED_PENDING_ACCEPTANCE', audit: 'DELIVERY_DETECTED' },
    WAIVE: { to: 'WAIVED', audit: 'COMMITMENT_WAIVED', requiresReason: true },
  },
  DELIVERED_PENDING_ACCEPTANCE: {
    CUSTOMER_CONFIRMED: { to: 'FULFILLED', audit: 'CUSTOMER_CONFIRMED' },
    ALTERNATIVE_CONFIRMATION: {
      to: 'FULFILLED',
      audit: 'ALTERNATIVE_CONFIRMATION',
      requiresReason: true,
    },
    GAP_REPORTED: { to: 'ACTIVE', audit: 'GAP_REPORTED', restartsDelivery: true },
    DELIVERY_REVOKED: { to: 'ACTIVE', audit: 'DELIVERY_REVOKED', restartsDelivery: true },
    WAIVE: { to: 'WAIVED', audit: 'COMMITMENT_WAIVED', requiresReason: true },
  },
  FULFILLED: {},
  WAIVED: {},
};

const ACTOR_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const MAX_REASON = 1000;

export interface TransitionOutcome {
  readonly commitment: Commitment;
  readonly auditType: AuditEventType;
  readonly before: Readonly<Record<string, string>>;
  readonly after: Readonly<Record<string, string>>;
}

export function transition(current: Commitment, event: LifecycleEvent): Result<TransitionOutcome> {
  const rule = TRANSITIONS[current.lifecycleState][event.type];
  if (rule === undefined) {
    return err(invalidTransition(current.lifecycleState, event.type));
  }
  if (!ACTOR_RE.test(event.actor)) {
    return err(validationError('actor', 'A transition needs a valid actor.'));
  }

  let reason: string | null = null;
  if (rule.requiresReason) {
    const raw = 'reason' in event ? event.reason.trim() : '';
    if (raw.length === 0) return err(reasonRequired(`${event.type.toLowerCase()} a commitment`));
    if (raw.length > MAX_REASON) {
      return err(validationError('reason', 'The reason is too long.'));
    }
    reason = raw;
  }

  const next: Commitment = {
    ...current,
    lifecycleState: rule.to,
    rowVersion: current.rowVersion + 1,
    updatedAt: event.at,
    updatedBy: event.actor,
    activatedAt: event.type === 'ACTIVATE' ? event.at : current.activatedAt,
    ...(rule.restartsDelivery
      ? { deliveryCycle: current.deliveryCycle + 1, riskStatus: 'UNKNOWN' as const }
      : {}),
  };

  return ok({
    commitment: next,
    auditType: rule.audit,
    before: { lifecycleState: current.lifecycleState },
    after: {
      lifecycleState: rule.to,
      ...(reason === null ? {} : { reason }),
    },
  });
}
