import type { EvaluationStatus } from '../forecast/forecast.types';
import type { DateOnly, IsoInstant } from '../shared/dates';
import type { Uuid } from '../shared/ids';
import type { MinorUnits } from '../shared/money';

/**
 * Lifecycle state is *what we have agreed*; evaluation status is *how the delivery looks*. They are
 * separate concepts on purpose (see ADR 0003). Jira `Done` can move a commitment to
 * DELIVERED_PENDING_ACCEPTANCE but only customer acceptance (or a governed alternative) fulfils it.
 */
export const LIFECYCLE_STATES = [
  'DRAFT',
  'ACTIVE',
  'DELIVERED_PENDING_ACCEPTANCE',
  'FULFILLED',
  'WAIVED',
] as const;

export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

/** States in which a promise is still open: evaluated, counted in exposure, notified about. */
export const OPEN_LIFECYCLE_STATES: readonly LifecycleState[] = [
  'ACTIVE',
  'DELIVERED_PENDING_ACCEPTANCE',
];

export function isOpenLifecycleState(state: LifecycleState): boolean {
  return OPEN_LIFECYCLE_STATES.includes(state);
}

export interface Commitment {
  readonly id: Uuid;
  /** Human handle, sequential per site (C-101, C-102, ...). `null` for rows created before it existed. */
  readonly reference: string | null;
  /** JSM organization id when the customer is mapped to one. */
  readonly customerOrgId: string | null;
  readonly customerName: string;
  /** Derived grouping identity (see `customerKey`). Never edited directly. */
  readonly customerKey: string;
  readonly title: string;
  readonly description: string | null;
  /** The contractual date: date-only, no time zone. */
  readonly dueDate: DateOnly;
  readonly graceDays: number;
  /**
   * Annual recurring revenue at stake, integer minor currency units. Editor-only data. `null` means
   * nobody recorded it (shown as "Not set"), which is different from a recorded zero.
   */
  readonly arr: MinorUnits | null;
  readonly consequence: string | null;
  readonly ownerAccountId: string;
  readonly lifecycleState: LifecycleState;
  /** Cache of the latest evaluation status. Written only by the evaluation use case. */
  readonly riskStatus: EvaluationStatus;
  readonly sourceRef: string | null;
  /** Demo data is flagged so it can never contaminate real analytics. */
  readonly isSynthetic: boolean;
  /** Which delivery attempt the next/current acceptance request belongs to. Starts at 1. */
  readonly deliveryCycle: number;
  /** Optimistic-concurrency token for user edits. */
  readonly rowVersion: number;
  readonly activatedAt: IsoInstant | null;
  readonly createdAt: IsoInstant;
  readonly updatedAt: IsoInstant;
  readonly createdBy: string;
  readonly updatedBy: string;
}
