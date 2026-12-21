/**
 * Test-only builders. All fixtures are synthetic: no real customer names, no real accounts.
 * Production code must never import from tests/.
 */
import type { DateOnly, IsoInstant } from '../../src/domain/shared/dates';
import { parseDateOnly, parseInstant } from '../../src/domain/shared/dates';
import type {
  AvailableIssueFact,
  DeliveryFacts,
  EvaluationClock,
  FixVersionFact,
  OpenChildFact,
  ThroughputHistory,
  UnavailableIssueFact,
} from '../../src/domain/forecast/forecast.types';

export function dateOnly(value: string): DateOnly {
  const r = parseDateOnly(value);
  if (!r.ok) throw new Error(`test fixture has invalid date-only value: ${value}`);
  return r.value;
}

export function instant(value: string): IsoInstant {
  const r = parseInstant(value);
  if (!r.ok) throw new Error(`test fixture has invalid instant: ${value}`);
  return r.value;
}

/** Noon UTC on `day`, used as a stable `now`. */
export function clockOn(day: string, time = '12:00:00'): EvaluationClock {
  return { today: dateOnly(day), now: instant(`${day}T${time}Z`) };
}

type IssueOverrides = Partial<{
  issueId: string;
  issueKey: string;
  role: AvailableIssueFact['role'];
  projectKey: string;
  isDone: boolean;
  resolutionDate: string | null;
  /** Exact resolution instant (ISO). Omitted = not provided by Jira. */
  resolvedAt: string | null;
  dueDate: string | null;
  fixVersions: readonly FixVersionFact[];
  openChildCount: number;
  openChildren: readonly OpenChildFact[];
  childrenTruncated: boolean;
}>;

let issueSeq = 0;

/** An open primary issue with no dates by default. */
export function issue(overrides: IssueOverrides = {}): AvailableIssueFact {
  issueSeq += 1;
  const n = issueSeq;
  const isDone = overrides.isDone ?? false;
  return {
    availability: 'OK',
    issueId: overrides.issueId ?? String(10_000 + n),
    issueKey: overrides.issueKey ?? `KEPT-${String(n)}`,
    role: overrides.role ?? 'PRIMARY',
    projectKey: overrides.projectKey ?? 'KEPT',
    isDone,
    resolutionDate:
      overrides.resolutionDate === undefined
        ? null
        : overrides.resolutionDate === null
          ? null
          : dateOnly(overrides.resolutionDate),
    ...(overrides.resolvedAt === undefined
      ? {}
      : { resolvedAt: overrides.resolvedAt === null ? null : instant(overrides.resolvedAt) }),
    dueDate:
      overrides.dueDate === undefined || overrides.dueDate === null
        ? null
        : dateOnly(overrides.dueDate),
    fixVersions: overrides.fixVersions ?? [],
    openChildCount: overrides.openChildCount ?? 0,
    openChildren: overrides.openChildren ?? [],
    childrenTruncated: overrides.childrenTruncated ?? false,
  };
}

export function doneIssue(
  resolutionDate: string,
  overrides: IssueOverrides = {},
): AvailableIssueFact {
  return issue({ ...overrides, isDone: true, resolutionDate });
}

export function unavailableIssue(
  reason: UnavailableIssueFact['reason'],
  role: UnavailableIssueFact['role'] = 'PRIMARY',
): UnavailableIssueFact {
  issueSeq += 1;
  return {
    availability: 'UNAVAILABLE',
    issueId: String(20_000 + issueSeq),
    issueKey: `KEPT-${String(issueSeq)}`,
    role,
    reason,
  };
}

export function version(
  name: string,
  releaseDate: string | null,
  released = false,
): FixVersionFact {
  return {
    id: `v-${name}`,
    name,
    released,
    releaseDate: releaseDate === null ? null : dateOnly(releaseDate),
  };
}

export function child(
  overrides: Partial<{
    issueKey: string;
    dueDate: string | null;
    sprintEndDate: string | null;
    fixVersions: readonly FixVersionFact[];
  }> = {},
): OpenChildFact {
  issueSeq += 1;
  return {
    issueKey: overrides.issueKey ?? `KEPT-${String(issueSeq)}`,
    dueDate: overrides.dueDate == null ? null : dateOnly(overrides.dueDate),
    sprintEndDate: overrides.sprintEndDate == null ? null : dateOnly(overrides.sprintEndDate),
    fixVersions: overrides.fixVersions ?? [],
  };
}

export function throughput(
  weekly: readonly (number | null)[],
  projectKey = 'KEPT',
): ThroughputHistory {
  return { projectKey, weeklyCompleted: weekly };
}

/** Fresh facts (fetched at the same instant as `clockOn`). */
export function facts(
  issues: readonly (AvailableIssueFact | UnavailableIssueFact)[],
  options: { throughput?: ThroughputHistory | null; fetchedAt?: string } = {},
): DeliveryFacts {
  return {
    outcome: 'AVAILABLE',
    fetchedAt: instant(options.fetchedAt ?? '2026-06-01T12:00:00Z'),
    issues,
    throughput: options.throughput ?? null,
  };
}
