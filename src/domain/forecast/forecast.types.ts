import type { DateOnly, IsoInstant } from '../shared/dates';

/** Forecast/risk status. Deliberately separate from the commitment lifecycle state. */
export type EvaluationStatus =
  'ON_TRACK' | 'WATCH' | 'AT_RISK' | 'BREACHED' | 'UNPLANNED' | 'UNKNOWN' | 'DELIVERED';

export type ForecastMethod = 'EXPLICIT' | 'THROUGHPUT' | 'COMBINED' | 'DELIVERED' | 'NONE';

/** Why an evaluation could not produce a trustworthy status. UNKNOWN is never rendered green. */
export type UnknownReason =
  | 'FETCH_FAILED'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'STALE_DATA'
  | 'MALFORMED_DATA'
  | 'PARTIAL_DATA'
  | 'NO_LINKED_WORK'
  | 'INSUFFICIENT_EVIDENCE';

export type LinkRole = 'PRIMARY' | 'SUPPORTING';

export interface FixVersionFact {
  readonly id: string;
  readonly name: string;
  readonly released: boolean;
  readonly releaseDate: DateOnly | null;
}

export interface OpenChildFact {
  readonly issueKey: string;
  readonly dueDate: DateOnly | null;
  /** End date of the (open) sprint the child is planned in, if any. */
  readonly sprintEndDate: DateOnly | null;
  readonly fixVersions: readonly FixVersionFact[];
}

export interface AvailableIssueFact {
  readonly availability: 'OK';
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: LinkRole;
  readonly projectKey: string;
  /** Jira status category is Done. */
  readonly isDone: boolean;
  /** Jira's own status name ("In Progress"), for display only. The engine never reads it. */
  readonly statusName?: string | null;
  /** Resolution date as a calendar day in the installation time zone. */
  readonly resolutionDate: DateOnly | null;
  /**
   * Exact moment Jira recorded the resolution. Used only to tell a delivery that happened after a
   * customer's gap report from the one they rejected (ADR 0022). Not part of the evaluation inputs
   * hash. Absent or null means Jira did not say, and nothing is guessed from the day.
   */
  readonly resolvedAt?: IsoInstant | null;
  readonly dueDate: DateOnly | null;
  readonly fixVersions: readonly FixVersionFact[];
  /** Exact number of open child issues (from a count, not from the possibly truncated list). */
  readonly openChildCount: number;
  readonly openChildren: readonly OpenChildFact[];
  /** True when `openChildren` does not contain every open child; dates may then be missing. */
  readonly childrenTruncated: boolean;
}

export type IssueUnavailableReason =
  'PERMISSION_DENIED' | 'NOT_FOUND' | 'FETCH_FAILED' | 'RATE_LIMITED';

export interface UnavailableIssueFact {
  readonly availability: 'UNAVAILABLE';
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: LinkRole;
  readonly reason: IssueUnavailableReason;
}

export type LinkedIssueFact = AvailableIssueFact | UnavailableIssueFact;

export interface ThroughputHistory {
  readonly projectKey: string;
  /**
   * Issues resolved per 7-day week in the same Jira project, oldest -> newest. `null` marks a week
   * with no usable data (e.g. before the project existed, or the fetch for that week failed).
   */
  readonly weeklyCompleted: readonly (number | null)[];
}

/**
 * Everything the evaluator knows about Jira. Always re-read from Jira before evaluating; an event
 * payload is never trusted as the latest truth.
 */
export type DeliveryFacts =
  | {
      readonly outcome: 'AVAILABLE';
      readonly fetchedAt: IsoInstant;
      readonly issues: readonly LinkedIssueFact[];
      readonly throughput: ThroughputHistory | null;
    }
  | {
      readonly outcome: 'UNAVAILABLE';
      readonly fetchedAt: IsoInstant;
      readonly reason: UnknownReason;
      readonly detail: string;
    };

export interface ForecastConfig {
  /** Slack below this many days is WATCH. */
  readonly riskMarginDays: number;
  /** A promise with no linked delivery work due within this many days is UNPLANNED. */
  readonly unplannedWindowDays: number;
  readonly monteCarloDraws: number;
  /** Minimum usable weekly samples before the throughput method is allowed. */
  readonly minThroughputWeeks: number;
  /** Only the most recent N weekly samples are used. */
  readonly maxThroughputWeeks: number;
  /** Safety cap on simulated duration; a draw reaching it reports the cap, never a silent drop. */
  readonly maxSimulatedWeeks: number;
  /** Facts older than this are treated as stale rather than trusted. */
  readonly maxFactAgeMinutes: number;
  /** Fixed seed (tests). `null` derives a stable seed from the simulation inputs. */
  readonly seed: number | null;
}

export const DEFAULT_FORECAST_CONFIG: ForecastConfig = {
  riskMarginDays: 7,
  unplannedWindowDays: 90,
  monteCarloDraws: 2000,
  minThroughputWeeks: 4,
  maxThroughputWeeks: 8,
  maxSimulatedWeeks: 520,
  maxFactAgeMinutes: 15,
  seed: null,
};

/** The only commitment fields the evaluator may look at. */
export interface EvaluationSubject {
  readonly dueDate: DateOnly;
  readonly graceDays: number;
}

export interface EvaluationClock {
  /** Calendar day in the installation time zone. Computed once by the caller. */
  readonly today: DateOnly;
  readonly now: IsoInstant;
}

export type ForecastDriverKind = 'ISSUE_DUE_DATE' | 'FIX_VERSION_RELEASE' | 'SPRINT_END';

/** A dated fact that contributed to the explicit forecast; powers "why is this at risk?". */
export interface ForecastDriver {
  readonly issueKey: string;
  readonly kind: ForecastDriverKind;
  readonly date: DateOnly;
  /** Fix-version name when relevant. */
  readonly label: string | null;
}

export interface SimulationSummary {
  readonly draws: number;
  readonly seed: number;
  readonly remainingItems: number;
  readonly usableWeeks: number;
  readonly p50Days: number;
  readonly p85Days: number;
  /** Draws that hit `maxSimulatedWeeks` (reported at the cap, not dropped). */
  readonly cappedDraws: number;
}

/** Compact, reproducible record of why the result is what it is. Contains no ARR or free text. */
export interface EvaluationSnapshot {
  readonly dueDate: DateOnly;
  readonly graceDays: number;
  readonly today: DateOnly;
  readonly primaryLinks: number;
  readonly openPrimaryLinks: number;
  readonly remainingItems: number | null;
  readonly explicitDatesInPast: boolean;
  readonly simulation: SimulationSummary | null;
  readonly riskMarginDays: number;
  readonly unplannedWindowDays: number;
}

export interface Evaluation {
  readonly status: EvaluationStatus;
  readonly method: ForecastMethod;
  readonly evaluatedAt: IsoInstant;
  /** Conservative forecast used for classification (never before `today` while work is open). */
  readonly forecastDate: DateOnly | null;
  readonly forecastP50: DateOnly | null;
  readonly forecastP85: DateOnly | null;
  /** Explicit-dates forecast `E`, before clamping to today. */
  readonly explicitForecast: DateOnly | null;
  /** `dueDate - forecastDate` in days; negative means the forecast lands after the due date. */
  readonly slackDays: number | null;
  readonly deliveredOn: DateOnly | null;
  readonly unknownReason: UnknownReason | null;
  readonly unknownDetail: string | null;
  readonly inputsHash: string;
  readonly drivers: readonly ForecastDriver[];
  readonly snapshot: EvaluationSnapshot;
}
