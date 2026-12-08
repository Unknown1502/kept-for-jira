import { DomainError } from '../shared/domain-error';
import type { LifecycleState } from './commitment.entity';

export function invalidTransition(from: LifecycleState, event: string): DomainError {
  return new DomainError('INVALID_TRANSITION', `A commitment in ${from} cannot handle ${event}.`, {
    context: { from, event },
  });
}

export function reasonRequired(action: string): DomainError {
  return new DomainError('REASON_REQUIRED', `A reason is required to ${action}.`, {
    field: 'reason',
  });
}

export function immutableInState(state: LifecycleState): DomainError {
  return new DomainError('IMMUTABLE_IN_STATE', `A ${state} commitment can no longer be edited.`, {
    context: { state },
  });
}

export function notEvaluable(state: LifecycleState): DomainError {
  return new DomainError(
    'INVARIANT_VIOLATION',
    `A ${state} commitment is not evaluated against delivery.`,
    { context: { state } },
  );
}
