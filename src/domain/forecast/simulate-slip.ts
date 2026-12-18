import { addDays, maxDateOnly } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import { collectExplicitDrivers, explicitForecastDate } from './explicit-forecast';
import type {
  AvailableIssueFact,
  DeliveryFacts,
  FixVersionFact,
  LinkedIssueFact,
  OpenChildFact,
} from './forecast.types';

/** Upper bound for a what-if delay: a year is already far beyond any plausible planning question. */
export const MAX_SLIP_DAYS = 365;

function isOpenAvailable(fact: LinkedIssueFact, issueId: string): fact is AvailableIssueFact {
  return fact.availability === 'OK' && fact.issueId === issueId && !fact.isDone;
}

/**
 * The date the issue's own open work currently lands on: the latest of its due date, its unreleased
 * fix versions and its open children's dates (the same drivers the forecast engine uses). `null`
 * when the issue is absent, done, unavailable or carries no dates at all.
 */
export function issueDeliveryDate(facts: DeliveryFacts, issueId: string): DateOnly | null {
  if (facts.outcome !== 'AVAILABLE') return null;
  const dates: DateOnly[] = [];
  for (const fact of facts.issues) {
    if (!isOpenAvailable(fact, issueId)) continue;
    const date = explicitForecastDate(collectExplicitDrivers([fact]));
    if (date !== null) dates.push(date);
  }
  return maxDateOnly(dates);
}

function shiftVersion(v: FixVersionFact, days: number): FixVersionFact {
  // A released version is history, not a plan: it never moves.
  return v.released || v.releaseDate === null
    ? v
    : { ...v, releaseDate: addDays(v.releaseDate, days) };
}

function shiftChild(c: OpenChildFact, days: number): OpenChildFact {
  return {
    ...c,
    dueDate: c.dueDate === null ? null : addDays(c.dueDate, days),
    sprintEndDate: c.sprintEndDate === null ? null : addDays(c.sprintEndDate, days),
    fixVersions: c.fixVersions.map((v) => shiftVersion(v, days)),
  };
}

/**
 * Pure what-if: returns a COPY of the facts in which every date owned by the open target issue
 * (its own due date and unreleased versions, and its open children's dates, sprint ends and
 * versions) is `days` later. Nothing else moves, the input is never mutated, no I/O happens, and
 * the unchanged facts are returned as-is for `days === 0` or an unavailable read.
 */
export function applyDelay(facts: DeliveryFacts, issueId: string, days: number): DeliveryFacts {
  if (facts.outcome !== 'AVAILABLE' || days === 0) return facts;
  if (!Number.isInteger(days) || days < 0 || days > MAX_SLIP_DAYS) {
    throw new RangeError('The delay must be a whole number of days between 0 and 365.');
  }
  return {
    ...facts,
    issues: facts.issues.map((fact): LinkedIssueFact => {
      if (!isOpenAvailable(fact, issueId)) return fact;
      return {
        ...fact,
        dueDate: fact.dueDate === null ? null : addDays(fact.dueDate, days),
        fixVersions: fact.fixVersions.map((v) => shiftVersion(v, days)),
        openChildren: fact.openChildren.map((c) => shiftChild(c, days)),
      };
    }),
  };
}

function setVersionDate(v: FixVersionFact, versionId: string, date: DateOnly): FixVersionFact {
  // A released version is history, and a version with no date has nothing to move.
  return v.id !== versionId || v.released || v.releaseDate === null
    ? v
    : { ...v, releaseDate: date };
}

/**
 * Pure release what-if: a COPY of the facts in which the one fix version `versionId` is released on
 * `date`, wherever the open linked issues and their open children carry it. Every other date stays,
 * the input is never mutated, and the SAME facts object comes back when nothing carries a movable
 * version of that id (released, undated, absent), so a caller can tell "no effect" from "moved".
 */
export function applyVersionDate(
  facts: DeliveryFacts,
  versionId: string,
  date: DateOnly,
): DeliveryFacts {
  if (facts.outcome !== 'AVAILABLE') return facts;
  // Each helper hands back the SAME array when nothing in it moved, so "unchanged" is an identity check.
  const move = (versions: readonly FixVersionFact[]): readonly FixVersionFact[] => {
    const next = versions.map((v) => setVersionDate(v, versionId, date));
    return next.some((v, i) => v !== versions[i]) ? next : versions;
  };
  const issues = facts.issues.map((fact): LinkedIssueFact => {
    if (fact.availability !== 'OK' || fact.isDone) return fact;
    const fixVersions = move(fact.fixVersions);
    const openChildren = fact.openChildren.map((c) => {
      const moved = move(c.fixVersions);
      return moved === c.fixVersions ? c : { ...c, fixVersions: moved };
    });
    const unchanged =
      fixVersions === fact.fixVersions && openChildren.every((c, i) => c === fact.openChildren[i]);
    return unchanged ? fact : { ...fact, fixVersions, openChildren };
  });
  return issues.every((f, i) => f === facts.issues[i]) ? facts : { ...facts, issues };
}
