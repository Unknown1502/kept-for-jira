import { maxDateOnly } from '../shared/dates';
import type { DateOnly } from '../shared/dates';
import type { AvailableIssueFact, FixVersionFact, ForecastDriver } from './forecast.types';

function versionDrivers(issueKey: string, versions: readonly FixVersionFact[]): ForecastDriver[] {
  const drivers: ForecastDriver[] = [];
  for (const v of versions) {
    // A released version no longer says anything about work that is still open.
    if (!v.released && v.releaseDate !== null) {
      drivers.push({ issueKey, kind: 'FIX_VERSION_RELEASE', date: v.releaseDate, label: v.name });
    }
  }
  return drivers;
}

/**
 * Every dated fact that bounds when the still-open work can land, from OPEN primary issues:
 *  - the issue's due date and its unreleased fix versions' release dates;
 *  - for each open child: its sprint end date, due date and unreleased fix versions.
 * Ordered latest-first (ties by key, then kind) so the first entry is what drives the forecast and
 * the whole list can explain "why is this at risk?".
 */
export function collectExplicitDrivers(
  openPrimaries: readonly AvailableIssueFact[],
): ForecastDriver[] {
  const drivers: ForecastDriver[] = [];
  for (const issue of openPrimaries) {
    if (issue.dueDate !== null) {
      drivers.push({
        issueKey: issue.issueKey,
        kind: 'ISSUE_DUE_DATE',
        date: issue.dueDate,
        label: null,
      });
    }
    drivers.push(...versionDrivers(issue.issueKey, issue.fixVersions));
    for (const child of issue.openChildren) {
      if (child.sprintEndDate !== null) {
        drivers.push({
          issueKey: child.issueKey,
          kind: 'SPRINT_END',
          date: child.sprintEndDate,
          label: null,
        });
      }
      if (child.dueDate !== null) {
        drivers.push({
          issueKey: child.issueKey,
          kind: 'ISSUE_DUE_DATE',
          date: child.dueDate,
          label: null,
        });
      }
      drivers.push(...versionDrivers(child.issueKey, child.fixVersions));
    }
  }
  return drivers.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.issueKey.localeCompare(b.issueKey) ||
      a.kind.localeCompare(b.kind),
  );
}

/** `E`: the latest applicable date, or `null` when the open work carries no dates at all. */
export function explicitForecastDate(drivers: readonly ForecastDriver[]): DateOnly | null {
  return maxDateOnly(drivers.map((d) => d.date));
}
