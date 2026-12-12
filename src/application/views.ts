import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import type { StoredEvaluation } from './ports';

/**
 * Short human-readable handle shown beside a commitment (e.g. in the Jira issue panel). Derived
 * from the id, so it needs no stored column; a sequential number would need a data-model change.
 */
export function commitmentReference(id: string, reference: string | null = null): string {
  return reference ?? `K-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

/** Operational fields every Jira user with app access may see. ARR is not among them. */
export interface CommitmentView {
  readonly id: string;
  /** C-101 style handle (or a K- fallback for rows created before references existed). */
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly graceDays: number;
  readonly consequence: string | null;
  readonly ownerAccountId: string;
  readonly lifecycleState: LifecycleState;
  readonly riskStatus: EvaluationStatus;
  readonly deliveryCycle: number;
  readonly rowVersion: number;
  readonly isSynthetic: boolean;
  readonly forecastDate: DateOnly | null;
  readonly forecastP50: DateOnly | null;
  readonly forecastP85: DateOnly | null;
  readonly slackDays: number | null;
  readonly forecastMethod: string | null;
  readonly lastEvaluatedAt: IsoInstant | null;
  readonly unknownReason: string | null;
}

/** Editor-only commercial fields. Present only in the editor shape, never as `undefined`. */
export interface EditorCommitmentView extends CommitmentView {
  /** `null` = not recorded ("Not set"). */
  readonly arr: number | null;
  readonly description: string | null;
  readonly sourceRef: string | null;
  readonly customerOrgId: string | null;
}

/**
 * Redaction at the service boundary. The non-editor shape is built from an explicit allowlist (no
 * spread of the entity), so a field added to `Commitment` later is private until someone opts it in.
 */
export function toView(
  commitment: Commitment,
  latest: StoredEvaluation | null,
  editor: boolean,
): CommitmentView | EditorCommitmentView {
  const base: CommitmentView = {
    id: commitment.id,
    reference: commitmentReference(commitment.id, commitment.reference),
    customerName: commitment.customerName,
    title: commitment.title,
    dueDate: commitment.dueDate,
    graceDays: commitment.graceDays,
    consequence: commitment.consequence,
    ownerAccountId: commitment.ownerAccountId,
    lifecycleState: commitment.lifecycleState,
    riskStatus: commitment.riskStatus,
    deliveryCycle: commitment.deliveryCycle,
    rowVersion: commitment.rowVersion,
    isSynthetic: commitment.isSynthetic,
    forecastDate: latest?.forecastDate ?? null,
    forecastP50: latest?.forecastP50 ?? null,
    forecastP85: latest?.forecastP85 ?? null,
    slackDays: latest?.slackDays ?? null,
    forecastMethod: latest?.method ?? null,
    lastEvaluatedAt: latest?.computedAt ?? null,
    unknownReason: latest?.errorCode ?? null,
  };
  if (!editor) return base;
  return {
    ...base,
    arr: commitment.arr,
    description: commitment.description,
    sourceRef: commitment.sourceRef,
    customerOrgId: commitment.customerOrgId,
  };
}
