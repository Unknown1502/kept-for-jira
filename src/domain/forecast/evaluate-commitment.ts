import { compareDateOnly, daysBetween, maxDateOnly } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import { inputsHash } from '../shared/hash';
import { collectExplicitDrivers, explicitForecastDate } from './explicit-forecast';
import type {
  AvailableIssueFact,
  DeliveryFacts,
  Evaluation,
  EvaluationClock,
  EvaluationSnapshot,
  EvaluationSubject,
  ForecastConfig,
  ForecastMethod,
  IssueUnavailableReason,
  LinkedIssueFact,
  SimulationSummary,
  UnknownReason,
} from './forecast.types';
import { classifyStatus } from './status-classifier';
import { forecastByThroughput } from './throughput-forecast';

/** Bound on drivers kept in the stored evaluation; the full list is only needed to explain. */
const MAX_DRIVERS = 10;
const MS_PER_MINUTE = 60_000;

const ISSUE_REASON_TO_UNKNOWN: Readonly<Record<IssueUnavailableReason, UnknownReason>> = {
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  NOT_FOUND: 'PARTIAL_DATA',
  FETCH_FAILED: 'FETCH_FAILED',
  RATE_LIMITED: 'RATE_LIMITED',
};

/** Order-independent, fetch-time-independent view of the facts, so equal facts hash equally. */
/**
 * The resolution instant only matters to the gap hold (ADR 0022), never to a forecast, so it stays out
 * of the inputs hash: a hash that moved with it would write a new evaluation for every issue.
 */
function withoutResolvedAt(issue: AvailableIssueFact): Omit<AvailableIssueFact, 'resolvedAt'> {
  const { resolvedAt: _omitted, ...rest } = issue;
  return rest;
}

function canonicalFacts(facts: DeliveryFacts): unknown {
  if (facts.outcome === 'UNAVAILABLE') return { outcome: facts.outcome, reason: facts.reason };
  const issues = [...facts.issues]
    .sort((a, b) => a.issueId.localeCompare(b.issueId))
    .map((issue) =>
      issue.availability === 'OK'
        ? {
            ...withoutResolvedAt(issue),
            fixVersions: [...issue.fixVersions].sort((a, b) => a.id.localeCompare(b.id)),
            openChildren: [...issue.openChildren]
              .sort((a, b) => a.issueKey.localeCompare(b.issueKey))
              .map((child) => ({
                ...child,
                fixVersions: [...child.fixVersions].sort((a, b) => a.id.localeCompare(b.id)),
              })),
          }
        : issue,
    );
  return { outcome: facts.outcome, issues, throughput: facts.throughput };
}

function emptySnapshot(
  subject: EvaluationSubject,
  clock: EvaluationClock,
  config: ForecastConfig,
  overrides: Partial<EvaluationSnapshot> = {},
): EvaluationSnapshot {
  return {
    dueDate: subject.dueDate,
    graceDays: subject.graceDays,
    today: clock.today,
    primaryLinks: 0,
    openPrimaryLinks: 0,
    remainingItems: null,
    explicitDatesInPast: false,
    simulation: null,
    riskMarginDays: config.riskMarginDays,
    unplannedWindowDays: config.unplannedWindowDays,
    ...overrides,
  };
}

/**
 * THE evaluation engine. Every surface (ledger, issue panel, notifications, JQL index, validator
 * data, Rovo actions) consumes this function's output; there is no other status logic.
 *
 * Pure and deterministic: no I/O, no clock, no randomness beyond the recorded seed. The caller
 * supplies freshly re-read Jira facts, the day "today" in the installation time zone, and config.
 * Missing, stale, forbidden or partial evidence yields UNKNOWN with a reason, never a green status.
 */
export function evaluateCommitment(
  subject: EvaluationSubject,
  facts: DeliveryFacts,
  clock: EvaluationClock,
  config: ForecastConfig,
): Evaluation {
  const hash = inputsHash({
    version: 1,
    subject: { dueDate: subject.dueDate, graceDays: subject.graceDays },
    today: clock.today,
    config,
    facts: canonicalFacts(facts),
  });

  const unknownEvaluation = (reason: UnknownReason, detail: string): Evaluation => ({
    status: 'UNKNOWN',
    method: 'NONE',
    evaluatedAt: clock.now,
    forecastDate: null,
    forecastP50: null,
    forecastP85: null,
    explicitForecast: null,
    slackDays: null,
    deliveredOn: null,
    unknownReason: reason,
    unknownDetail: detail,
    inputsHash: hash,
    drivers: [],
    snapshot: emptySnapshot(subject, clock, config),
  });

  if (facts.outcome === 'UNAVAILABLE') {
    return unknownEvaluation(facts.reason, facts.detail);
  }

  const ageMs = Date.parse(clock.now) - Date.parse(facts.fetchedAt);
  if (ageMs > config.maxFactAgeMinutes * MS_PER_MINUTE) {
    return unknownEvaluation(
      'STALE_DATA',
      `Jira data is older than ${String(config.maxFactAgeMinutes)} minutes.`,
    );
  }

  // Only PRIMARY links carry the promise. SUPPORTING links are context and never change status.
  const primaries: readonly LinkedIssueFact[] = facts.issues.filter((i) => i.role === 'PRIMARY');
  const unreadable = primaries.find((i) => i.availability === 'UNAVAILABLE');
  if (unreadable?.availability === 'UNAVAILABLE') {
    return unknownEvaluation(
      ISSUE_REASON_TO_UNKNOWN[unreadable.reason],
      `Linked issue ${unreadable.issueKey} could not be read (${unreadable.reason}).`,
    );
  }
  const readable = primaries.filter((i): i is AvailableIssueFact => i.availability === 'OK');
  const open = readable.filter((i) => !i.isDone);
  const delivered = readable.length > 0 && open.length === 0;

  if (delivered) {
    const deliveredOn = maxDateOnly(
      readable.flatMap((i) => (i.resolutionDate === null ? [] : [i.resolutionDate])),
    );
    return {
      status: 'DELIVERED',
      method: 'DELIVERED',
      evaluatedAt: clock.now,
      forecastDate: deliveredOn,
      forecastP50: null,
      forecastP85: null,
      explicitForecast: null,
      slackDays: deliveredOn === null ? null : daysBetween(deliveredOn, subject.dueDate),
      deliveredOn,
      unknownReason: null,
      unknownDetail: null,
      inputsHash: hash,
      drivers: [],
      snapshot: emptySnapshot(subject, clock, config, {
        primaryLinks: readable.length,
        openPrimaryLinks: 0,
      }),
    };
  }

  // Open work remains. A truncated child list could hide later dates, so any forecast built from
  // it could be falsely optimistic: withhold the forecast instead of guessing.
  const partial = open.some((i) => i.childrenTruncated);
  const drivers = partial ? [] : collectExplicitDrivers(open);
  const explicit = partial ? null : explicitForecastDate(drivers);

  const remainingItems = open.reduce((sum, i) => sum + Math.max(1, i.openChildCount), 0);
  const throughput =
    partial || open.length === 0
      ? null
      : forecastByThroughput({
          remainingItems,
          history: facts.throughput,
          today: clock.today,
          config,
        });

  let method: ForecastMethod = 'NONE';
  let base: DateOnly | null = null;
  if (explicit !== null && throughput !== null) {
    method = 'COMBINED';
    base = compareDateOnly(explicit, throughput.p85) === 1 ? explicit : throughput.p85;
  } else if (explicit !== null) {
    method = 'EXPLICIT';
    base = explicit;
  } else if (throughput !== null) {
    method = 'THROUGHPUT';
    base = throughput.p85;
  }

  // Open work cannot finish in the past, so a forecast is never earlier than today.
  const forecastDate =
    base === null ? null : compareDateOnly(base, clock.today) === -1 ? clock.today : base;

  const classification = classifyStatus({
    dueDate: subject.dueDate,
    graceDays: subject.graceDays,
    today: clock.today,
    hasPrimaryLinks: readable.length > 0,
    delivered: false,
    forecastDate,
    riskMarginDays: config.riskMarginDays,
    unplannedWindowDays: config.unplannedWindowDays,
  });

  const simulation: SimulationSummary | null = throughput?.summary ?? null;
  const unknownReason =
    classification.unknownReason === 'INSUFFICIENT_EVIDENCE' && partial
      ? 'PARTIAL_DATA'
      : classification.unknownReason;

  return {
    status: classification.status,
    method,
    evaluatedAt: clock.now,
    forecastDate,
    forecastP50: throughput?.p50 ?? null,
    forecastP85: throughput?.p85 ?? null,
    explicitForecast: explicit,
    slackDays: forecastDate === null ? null : daysBetween(forecastDate, subject.dueDate),
    deliveredOn: null,
    unknownReason,
    unknownDetail: unknownDetail(unknownReason),
    inputsHash: hash,
    drivers: drivers.slice(0, MAX_DRIVERS),
    snapshot: emptySnapshot(subject, clock, config, {
      primaryLinks: readable.length,
      openPrimaryLinks: open.length,
      remainingItems: readable.length === 0 ? null : remainingItems,
      explicitDatesInPast: explicit !== null && compareDateOnly(explicit, clock.today) === -1,
      simulation,
    }),
  };
}

function unknownDetail(reason: UnknownReason | null): string | null {
  switch (reason) {
    case null:
      return null;
    case 'NO_LINKED_WORK':
      return 'No delivery work is linked to this commitment yet.';
    case 'INSUFFICIENT_EVIDENCE':
      return 'Linked work has no planned dates and there is too little throughput history to forecast.';
    case 'PARTIAL_DATA':
      return 'Not every open child issue could be read, so a forecast would be unreliable.';
    default:
      return 'Evidence could not be established.';
  }
}
