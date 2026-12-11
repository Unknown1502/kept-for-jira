import { isOpenLifecycleState } from '../commitments/commitment.entity';
import type { Commitment } from '../commitments/commitment.entity';
import { notEvaluable } from '../commitments/commitment.errors';
import type { DateOnly, IsoInstant } from '../shared/dates';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { evaluateCommitment } from './evaluate-commitment';
import type {
  DeliveryFacts,
  Evaluation,
  EvaluationClock,
  EvaluationStatus,
  ForecastConfig,
} from './forecast.types';

export type RiskClassification = 'NONE' | 'ELEVATED' | 'CRITICAL' | 'UNVERIFIED' | 'COMPLETE';

/** Machine-readable reasons. A status never changes without at least one of these. */
export type ReasonCode =
  | 'ALL_PRIMARY_WORK_DONE'
  | 'PAST_DUE_UNDELIVERED'
  | 'NO_LINKED_WORK_DUE_SOON'
  | 'FORECAST_AFTER_DUE_DATE'
  | 'SLACK_BELOW_MARGIN'
  | 'FORECAST_WITHIN_DUE_DATE'
  | 'FORECAST_FROM_EXPLICIT_DATES'
  | 'FORECAST_FROM_THROUGHPUT'
  | 'FORECAST_COMBINED'
  | 'FORECAST_SLIPPED'
  | 'FORECAST_IMPROVED'
  | 'STATUS_UNCHANGED'
  | 'NEWLY_EVALUATED'
  | 'UNKNOWN_NO_LINKED_WORK'
  | 'UNKNOWN_INSUFFICIENT_EVIDENCE'
  | 'UNKNOWN_FETCH_FAILED'
  | 'UNKNOWN_PERMISSION_DENIED'
  | 'UNKNOWN_RATE_LIMITED'
  | 'UNKNOWN_STALE_DATA'
  | 'UNKNOWN_MALFORMED_DATA'
  | 'UNKNOWN_PARTIAL_DATA';

/** What a human should do next. Rendered in the UI and in the owner notification. */
export type NextAction =
  | 'NONE'
  | 'MONITOR'
  | 'REVIEW_PLAN_OR_RENEGOTIATE'
  | 'LINK_WORK_OR_RENEGOTIATE'
  | 'RESOLVE_BREACH'
  | 'REQUEST_CUSTOMER_ACCEPTANCE'
  | 'RESTORE_JIRA_ACCESS_OR_LINK'
  | 'ADD_DATES_TO_LINKED_WORK';

export interface EvaluationOutcome {
  readonly commitmentId: string;
  readonly previousStatus: EvaluationStatus;
  readonly newStatus: EvaluationStatus;
  readonly statusChanged: boolean;
  readonly evaluatedAt: IsoInstant;
  readonly dueDate: DateOnly;
  readonly forecastDate: DateOnly | null;
  readonly previousForecastDate: DateOnly | null;
  readonly deliveredOn: DateOnly | null;
  readonly slackDays: number | null;
  readonly riskClassification: RiskClassification;
  readonly reasonCodes: readonly ReasonCode[];
  /** Plain language, contains no ARR, emails or free text from the commitment. */
  readonly explanation: string;
  readonly requiredNextAction: NextAction;
  readonly evaluation: Evaluation;
}

export interface EvaluateInput {
  readonly commitment: Commitment;
  readonly facts: DeliveryFacts;
  readonly clock: EvaluationClock;
  readonly config: ForecastConfig;
  /** Forecast date of the previous stored evaluation, to describe a slip. */
  readonly previousForecastDate?: DateOnly | null;
  /** Previous status when it differs from the cached one; defaults to `commitment.riskStatus`. */
  readonly previousStatus?: EvaluationStatus;
}

const CLASSIFICATION: Readonly<Record<EvaluationStatus, RiskClassification>> = {
  ON_TRACK: 'NONE',
  WATCH: 'ELEVATED',
  AT_RISK: 'CRITICAL',
  BREACHED: 'CRITICAL',
  UNPLANNED: 'ELEVATED',
  UNKNOWN: 'UNVERIFIED',
  DELIVERED: 'COMPLETE',
};

const NEXT_ACTION: Readonly<Record<EvaluationStatus, NextAction>> = {
  ON_TRACK: 'NONE',
  WATCH: 'MONITOR',
  AT_RISK: 'REVIEW_PLAN_OR_RENEGOTIATE',
  BREACHED: 'RESOLVE_BREACH',
  UNPLANNED: 'LINK_WORK_OR_RENEGOTIATE',
  UNKNOWN: 'RESTORE_JIRA_ACCESS_OR_LINK',
  DELIVERED: 'REQUEST_CUSTOMER_ACCEPTANCE',
};

function statusReason(status: EvaluationStatus): ReasonCode {
  switch (status) {
    case 'DELIVERED':
      return 'ALL_PRIMARY_WORK_DONE';
    case 'BREACHED':
      return 'PAST_DUE_UNDELIVERED';
    case 'UNPLANNED':
      return 'NO_LINKED_WORK_DUE_SOON';
    case 'AT_RISK':
      return 'FORECAST_AFTER_DUE_DATE';
    case 'WATCH':
      return 'SLACK_BELOW_MARGIN';
    case 'ON_TRACK':
      return 'FORECAST_WITHIN_DUE_DATE';
    case 'UNKNOWN':
      return 'UNKNOWN_INSUFFICIENT_EVIDENCE';
  }
}

function unknownReason(evaluation: Evaluation): ReasonCode {
  return `UNKNOWN_${evaluation.unknownReason ?? 'INSUFFICIENT_EVIDENCE'}` as ReasonCode;
}

function describe(o: {
  status: EvaluationStatus;
  previous: EvaluationStatus;
  dueDate: DateOnly;
  evaluation: Evaluation;
}): string {
  const { status, dueDate, evaluation } = o;
  const forecast = evaluation.forecastDate ?? 'no date';
  const slack = evaluation.slackDays;
  const delta = o.previous === status ? '' : ` (was ${o.previous})`;
  switch (status) {
    case 'DELIVERED':
      return `All primary linked work is done${evaluation.deliveredOn === null ? '' : ` as of ${evaluation.deliveredOn}`}. Customer acceptance is still required${delta}.`;
    case 'BREACHED':
      return `The contractual date ${dueDate} has passed (including grace) and the work is not delivered${delta}.`;
    case 'UNPLANNED':
      return `No delivery work is linked and the contractual date ${dueDate} is near${delta}.`;
    case 'AT_RISK':
      return `Forecast ${forecast} is after the contractual date ${dueDate}${slack === null ? '' : ` by ${String(Math.abs(slack))} day(s)`}${delta}.`;
    case 'WATCH':
      return `Forecast ${forecast} leaves only ${String(slack ?? 0)} day(s) before ${dueDate}${delta}.`;
    case 'ON_TRACK':
      return `Forecast ${forecast} is ${String(slack ?? 0)} day(s) ahead of ${dueDate}${delta}.`;
    case 'UNKNOWN':
      return `Delivery status could not be established: ${evaluation.unknownDetail ?? 'insufficient evidence'}${delta}`;
  }
}

/**
 * Auditable wrapper around the single engine `evaluateCommitment`. It adds no status logic: it
 * explains the engine's verdict (reason codes, plain-language explanation, next action) and records
 * the transition from the previous status. Only open commitments are evaluated.
 */
export function evaluate(input: EvaluateInput): Result<EvaluationOutcome> {
  const { commitment, facts, clock, config } = input;
  if (!isOpenLifecycleState(commitment.lifecycleState)) {
    return err(notEvaluable(commitment.lifecycleState));
  }
  const evaluation = evaluateCommitment(
    { dueDate: commitment.dueDate, graceDays: commitment.graceDays },
    facts,
    clock,
    config,
  );
  const previous = input.previousStatus ?? commitment.riskStatus;
  const previousForecast = input.previousForecastDate ?? null;
  const status = evaluation.status;

  const reasons: ReasonCode[] = [
    status === 'UNKNOWN' ? unknownReason(evaluation) : statusReason(status),
  ];
  if (evaluation.method === 'EXPLICIT') reasons.push('FORECAST_FROM_EXPLICIT_DATES');
  if (evaluation.method === 'THROUGHPUT') reasons.push('FORECAST_FROM_THROUGHPUT');
  if (evaluation.method === 'COMBINED') reasons.push('FORECAST_COMBINED');
  if (previousForecast !== null && evaluation.forecastDate !== null) {
    if (evaluation.forecastDate > previousForecast) reasons.push('FORECAST_SLIPPED');
    else if (evaluation.forecastDate < previousForecast) reasons.push('FORECAST_IMPROVED');
  }
  reasons.push(previous === status ? 'STATUS_UNCHANGED' : 'NEWLY_EVALUATED');

  return ok({
    commitmentId: commitment.id,
    previousStatus: previous,
    newStatus: status,
    statusChanged: previous !== status,
    evaluatedAt: clock.now,
    dueDate: commitment.dueDate,
    forecastDate: evaluation.forecastDate,
    previousForecastDate: previousForecast,
    deliveredOn: evaluation.deliveredOn,
    slackDays: evaluation.slackDays,
    riskClassification: CLASSIFICATION[status],
    reasonCodes: reasons,
    explanation: describe({ status, previous, dueDate: commitment.dueDate, evaluation }),
    requiredNextAction:
      status === 'UNKNOWN' && evaluation.unknownReason === 'INSUFFICIENT_EVIDENCE'
        ? 'ADD_DATES_TO_LINKED_WORK'
        : NEXT_ACTION[status],
    evaluation,
  });
}
