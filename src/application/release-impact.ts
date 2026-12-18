import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import { evaluate } from '../domain/forecast/evaluation-outcome';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import type {
  DeliveryFacts,
  EvaluationStatus,
  ForecastConfig,
} from '../domain/forecast/forecast.types';
import { applyVersionDate } from '../domain/forecast/simulate-slip';
import { addDays, daysBetween, parseDateOnly } from '../domain/shared/dates';
import type { DateOnly } from '../domain/shared/dates';
import { validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, CommitmentLink, Deps } from './ports';
import { consequenceThreshold } from './presentation/delta';
import { formatDate } from './presentation/format';
import { riskDisplay } from './presentation/status';
import { loadForecastConfig } from './support';
import { commitmentReference } from './views';

/** A what-if models at most a year of movement either way, like the issue what-if. */
export const MAX_RELEASE_SHIFT_DAYS = 365;
/** Commitments evaluated per preview. Beyond it the result says so instead of silently dropping rows. */
export const MAX_RELEASE_COMMITMENTS = 25;
const READ_BATCH = 5;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}$/;
const VERSION_ID_RE = /^[1-9]\d{0,18}$/;

export const PREVIEW_ONLY_NOTICE = 'Preview only — no Jira or Kept records were changed.';

// ---------------------------------------------------------------------------------------------
// The versions a user can choose from
// ---------------------------------------------------------------------------------------------

export interface ReleaseVersionOption {
  readonly id: string;
  readonly name: string;
  /** Null: the version has no release date, so there is nothing to move. */
  readonly releaseDate: DateOnly | null;
}

export interface ReleaseVersionList {
  readonly projectKey: string;
  /** Unreleased, unarchived versions: the only ones a release date can still slip. */
  readonly versions: readonly ReleaseVersionOption[];
  /** Versions left out because they are already released or archived. */
  readonly hiddenCount: number;
  readonly truncated: boolean;
}

function projectKeyOf(input: unknown): Result<string> {
  return typeof input === 'string' && PROJECT_KEY_RE.test(input)
    ? ok(input)
    : err(validationError('projectKey', 'Choose a Jira project.'));
}

const FAILURE_TEXT = {
  NOT_FOUND: 'That Jira project was not found, or you cannot browse it.',
  PERMISSION_DENIED: 'Jira does not let you see the versions of that project.',
  RATE_LIMITED: 'Jira is busy. Try again in a moment.',
  FETCH_FAILED: 'Jira did not answer. Try again in a moment.',
} as const;

/** READ ONLY. The project's releases as the signed-in user may see them. */
export async function listReleaseVersions(
  deps: Deps,
  caller: Caller,
  projectKeyInput: unknown,
): Promise<Result<ReleaseVersionList>> {
  const key = projectKeyOf(projectKeyInput);
  if (!key.ok) return key;
  const listed = await deps.releases.list(caller.accountId, key.value);
  if (!listed.ok) {
    return err(validationError('projectKey', FAILURE_TEXT[listed.reason]));
  }
  const open = listed.versions.filter((v) => !v.released && !v.archived);
  const versions = open
    .map((v): ReleaseVersionOption => ({ id: v.id, name: v.name, releaseDate: v.releaseDate }))
    .sort(
      (a, b) =>
        (a.releaseDate ?? '9999-99-99').localeCompare(b.releaseDate ?? '9999-99-99') ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  return ok({
    projectKey: key.value,
    versions,
    hiddenCount: listed.versions.length - open.length,
    truncated: listed.truncated,
  });
}

// ---------------------------------------------------------------------------------------------
// The preview
// ---------------------------------------------------------------------------------------------

export interface ImpactSide {
  readonly status: EvaluationStatus;
  readonly statusLabel: string;
  readonly forecastDate: DateOnly | null;
  /** Promise Delta in days: contract date minus forecast (negative = after the promise). */
  readonly slackDays: number | null;
}

export interface ReleaseImpactRow {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly contractDate: DateOnly;
  readonly graceDays: number;
  readonly lifecycleState: LifecycleState;
  /** False when either side could not be evaluated: the row then says why and counts nowhere else. */
  readonly evaluable: boolean;
  readonly notEvaluableReason: string | null;
  readonly before: ImpactSide;
  readonly after: ImpactSide;
  /** `after - before` Promise Delta in days (negative = less room); null if either side is unknown. */
  readonly slackChangeDays: number | null;
  /** The forecast date moved this many days (positive = later); null if either side has none. */
  readonly forecastMovedDays: number | null;
  readonly changesRisk: boolean;
  readonly crossesIntoWatch: boolean;
  readonly crossesIntoAtRisk: boolean;
  /** The forecast now lands after the contract date plus its grace days. */
  readonly reachesBreachDate: boolean;
  /** The consequence date written in the commitment, when the forecast reaches it. */
  readonly reachesConsequence: string | null;
  readonly improves: boolean;
  /** The Jira work this promise depends on (keys and roles only). */
  readonly linkedIssues: readonly {
    readonly issueKey: string;
    readonly role: 'PRIMARY' | 'SUPPORTING';
  }[];
}

export interface ReleaseImpactSummary {
  /** Commitments found for this release and shown (evaluated or not). */
  readonly affected: number;
  readonly evaluated: number;
  readonly notEvaluated: number;
  readonly riskChanged: number;
  readonly stayOnTrack: number;
  readonly becomeWatch: number;
  readonly becomeAtRisk: number;
  readonly potentiallyBreached: number;
  readonly improved: number;
  readonly sentence: string;
}

export interface ReleaseImpactCoverage {
  /** False whenever any part of the picture is missing: a partial result is never shown as complete. */
  readonly complete: boolean;
  readonly notes: readonly string[];
}

export interface ReleaseImpactReady {
  readonly state: 'READY';
  /** Literal marker so no consumer can mistake this for persisted data. */
  readonly simulation: 'NOT_SAVED';
  readonly notice: typeof PREVIEW_ONLY_NOTICE;
  readonly projectKey: string;
  readonly version: {
    readonly id: string;
    readonly name: string;
    readonly currentReleaseDate: DateOnly;
    readonly proposedReleaseDate: DateOnly;
    /** Signed days: positive = later. */
    readonly shiftDays: number;
    readonly direction: 'LATER' | 'EARLIER';
  };
  readonly summary: ReleaseImpactSummary;
  readonly coverage: ReleaseImpactCoverage;
  /** Worst proposed outcome first. */
  readonly commitments: readonly ReleaseImpactRow[];
}

export type UnavailableCode =
  | 'PROJECT_UNAVAILABLE'
  | 'VERSION_NOT_FOUND'
  | 'VERSION_RELEASED'
  | 'VERSION_ARCHIVED'
  | 'NO_CURRENT_DATE'
  | 'NO_CHANGE'
  | 'SHIFT_TOO_LARGE'
  | 'ISSUES_UNAVAILABLE';

export interface ReleaseImpactUnavailable {
  readonly state: 'UNAVAILABLE';
  readonly simulation: 'NOT_SAVED';
  readonly notice: typeof PREVIEW_ONLY_NOTICE;
  readonly code: UnavailableCode;
  /** Why the analysis cannot be completed, in words a person can act on. */
  readonly message: string;
}

export type ReleaseImpactResult = ReleaseImpactReady | ReleaseImpactUnavailable;

const unavailable = (code: UnavailableCode, message: string): Result<ReleaseImpactResult> =>
  ok({ state: 'UNAVAILABLE', simulation: 'NOT_SAVED', notice: PREVIEW_ONLY_NOTICE, code, message });

/** Higher is worse. UNKNOWN is never compared: an unknown side makes the row "not evaluated". */
const SEVERITY: Readonly<Record<EvaluationStatus, number>> = {
  DELIVERED: 0,
  ON_TRACK: 1,
  WATCH: 2,
  UNPLANNED: 3,
  UNKNOWN: 4,
  AT_RISK: 5,
  BREACHED: 6,
};

interface Subject {
  readonly commitment: Commitment;
  readonly links: readonly CommitmentLink[];
  readonly facts: DeliveryFacts;
  readonly previous: EvaluationStatus;
  readonly previousForecast: DateOnly | null;
}

async function readFacts(deps: Deps, links: readonly CommitmentLink[]): Promise<DeliveryFacts> {
  try {
    return await deps.facts.read(links);
  } catch {
    deps.logger.error('release_impact.facts_failed', {});
    return {
      outcome: 'UNAVAILABLE',
      fetchedAt: deps.clock.now(),
      reason: 'FETCH_FAILED',
      detail: 'Jira delivery facts could not be read.',
    };
  }
}

function sideOf(o: EvaluationOutcome): ImpactSide {
  return {
    status: o.newStatus,
    statusLabel: riskDisplay(o.newStatus).label,
    forecastDate: o.newStatus === 'UNKNOWN' ? null : o.forecastDate,
    slackDays: o.newStatus === 'UNKNOWN' ? null : o.slackDays,
  };
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? '' : 's'}`;
}

function rowOf(
  deps: Deps,
  config: ForecastConfig,
  s: Subject,
  versionId: string,
  proposed: DateOnly,
  today: DateOnly,
): ReleaseImpactRow {
  const c = s.commitment;
  const run = (facts: DeliveryFacts, previous: EvaluationStatus) =>
    evaluate({
      commitment: c,
      facts,
      clock: { today, now: deps.clock.now() },
      config,
      previousStatus: previous,
      previousForecastDate: s.previousForecast,
    });
  const before = run(s.facts, s.previous);
  const moved = applyVersionDate(s.facts, versionId, proposed);
  const after = before.ok ? run(moved, before.value.newStatus) : before;

  const base = {
    id: c.id,
    reference: commitmentReference(c.id, c.reference),
    customerName: c.customerName,
    title: c.title,
    contractDate: c.dueDate,
    graceDays: c.graceDays,
    lifecycleState: c.lifecycleState,
    linkedIssues: s.links.map((l) => ({ issueKey: l.issueKey, role: l.role })),
  };
  const none: ImpactSide = {
    status: 'UNKNOWN',
    statusLabel: riskDisplay('UNKNOWN').label,
    forecastDate: null,
    slackDays: null,
  };
  const blank = {
    slackChangeDays: null,
    forecastMovedDays: null,
    changesRisk: false,
    crossesIntoWatch: false,
    crossesIntoAtRisk: false,
    reachesBreachDate: false,
    reachesConsequence: null,
    improves: false,
  };
  if (!before.ok || !after.ok) {
    return {
      ...base,
      ...blank,
      evaluable: false,
      notEvaluableReason: 'This commitment is not in a state Kept forecasts.',
      before: none,
      after: none,
    };
  }
  const b = sideOf(before.value);
  const a = sideOf(after.value);
  if (b.status === 'UNKNOWN' || a.status === 'UNKNOWN') {
    return {
      ...base,
      ...blank,
      evaluable: false,
      notEvaluableReason:
        'Kept could not read enough of the linked Jira work to forecast this commitment.',
      before: b,
      after: a,
    };
  }
  const limit = addDays(c.dueDate, c.graceDays);
  const threshold = consequenceThreshold(c.consequence, c.dueDate);
  const beyond = (d: DateOnly | null): boolean => d !== null && d > limit;
  const reachesBreachDate = beyond(a.forecastDate) && !beyond(b.forecastDate);
  const reachesConsequence =
    threshold !== null &&
    a.forecastDate !== null &&
    a.forecastDate > threshold.date &&
    !(b.forecastDate !== null && b.forecastDate > threshold.date)
      ? threshold.label
      : null;
  return {
    ...base,
    evaluable: true,
    notEvaluableReason: null,
    before: b,
    after: a,
    slackChangeDays:
      a.slackDays === null || b.slackDays === null ? null : a.slackDays - b.slackDays,
    forecastMovedDays:
      a.forecastDate === null || b.forecastDate === null
        ? null
        : daysBetween(b.forecastDate, a.forecastDate),
    changesRisk: a.status !== b.status,
    crossesIntoWatch: a.status === 'WATCH' && SEVERITY[b.status] < SEVERITY.WATCH,
    crossesIntoAtRisk: a.status === 'AT_RISK' && (b.status === 'ON_TRACK' || b.status === 'WATCH'),
    reachesBreachDate,
    reachesConsequence,
    improves: SEVERITY[a.status] < SEVERITY[b.status],
  };
}

function summarise(
  rows: readonly ReleaseImpactRow[],
  versionName: string,
  current: DateOnly,
  proposed: DateOnly,
  direction: 'LATER' | 'EARLIER',
  complete: boolean,
): ReleaseImpactSummary {
  const evaluated = rows.filter((r) => r.evaluable);
  const count = (pick: (r: ReleaseImpactRow) => boolean): number => evaluated.filter(pick).length;
  const becomeAtRisk = count((r) => r.crossesIntoAtRisk);
  const becomeWatch = count((r) => r.crossesIntoWatch);
  const potentiallyBreached = count((r) => r.reachesBreachDate);
  const improved = count((r) => r.improves);
  const move = `Moving release ${versionName} from ${formatDate(current)} to ${formatDate(proposed)}`;
  const caveat = complete ? '' : ' This is a partial result: see the coverage notes.';

  let sentence: string;
  if (rows.length === 0) {
    sentence = `${move}: no open Kept commitment depends on this release.${caveat}`;
  } else if (becomeAtRisk + becomeWatch + potentiallyBreached > 0) {
    const parts = [
      becomeAtRisk > 0 ? `put ${plural(becomeAtRisk, 'commitment')} at risk` : null,
      becomeWatch > 0 ? `move ${plural(becomeWatch, 'commitment')} to Watch` : null,
      potentiallyBreached > 0
        ? `push ${plural(potentiallyBreached, 'forecast')} past the date the contract allows`
        : null,
    ].filter((p): p is string => p !== null);
    sentence = `${move} could ${parts.join(', ')}.${caveat}`;
  } else if (direction === 'EARLIER' && improved > 0) {
    sentence = `${move} could improve ${plural(improved, 'commitment')} and worsen none.${caveat}`;
  } else {
    sentence = `${move} would not move any of the ${plural(evaluated.length, 'evaluated commitment')} into Watch or At risk.${caveat}`;
  }
  return {
    affected: rows.length,
    evaluated: evaluated.length,
    notEvaluated: rows.length - evaluated.length,
    riskChanged: count((r) => r.changesRisk),
    stayOnTrack: count((r) => r.before.status === 'ON_TRACK' && r.after.status === 'ON_TRACK'),
    becomeWatch,
    becomeAtRisk,
    potentiallyBreached,
    improved,
    sentence,
  };
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  }
  return out;
}

/**
 * "What happens to our customer promises if this release slips?" A NON-PERSISTENT what-if.
 *
 * It reads Jira (the project's versions as the signed-in user, the issues carrying the version as
 * the app) and the Kept ledger, then evaluates every open commitment that depends on the release
 * twice with the one engine (`evaluate`): with Jira's facts as they are, and with a copy in which
 * only that version has the proposed date. It never writes a commitment, evaluation, audit event,
 * setting, outbox slot or issue property, never changes a Jira version or issue, never enqueues or
 * notifies. ARR is not part of the result at all. Anything it could not see is reported as a gap in
 * `coverage`, so a partial answer is never presented as complete.
 */
export async function previewReleaseSlip(
  deps: Deps,
  caller: Caller,
  input: unknown,
): Promise<Result<ReleaseImpactResult>> {
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const key = projectKeyOf(raw['projectKey']);
  if (!key.ok) return key;
  const versionId = raw['versionId'];
  if (typeof versionId !== 'string' || !VERSION_ID_RE.test(versionId)) {
    return err(validationError('versionId', 'Choose a release.'));
  }
  const dateText = raw['proposedDate'];
  if (typeof dateText !== 'string' || dateText.length === 0) {
    return err(validationError('proposedDate', 'Choose the proposed release date.'));
  }
  const parsed = parseDateOnly(dateText);
  if (!parsed.ok) {
    return err(validationError('proposedDate', 'Use a calendar date such as 2027-02-12.'));
  }
  const proposed = parsed.value;

  // The version, as the user may see it. A version Jira does not show them is "not found" here.
  const listed = await deps.releases.list(caller.accountId, key.value);
  if (!listed.ok) {
    return unavailable('PROJECT_UNAVAILABLE', FAILURE_TEXT[listed.reason]);
  }
  const version = listed.versions.find((v) => v.id === versionId);
  if (version === undefined) {
    return unavailable(
      'VERSION_NOT_FOUND',
      listed.truncated
        ? 'That release is not among the first versions Jira returned for this project.'
        : 'That release was not found in this project, or you cannot see it in Jira.',
    );
  }
  if (version.released) {
    return unavailable(
      'VERSION_RELEASED',
      `Release ${version.name} is already released. A released version is history, so its date cannot slip.`,
    );
  }
  if (version.archived) {
    return unavailable('VERSION_ARCHIVED', `Release ${version.name} is archived.`);
  }
  if (version.releaseDate === null) {
    return unavailable(
      'NO_CURRENT_DATE',
      `Release ${version.name} has no release date in Jira, so there is no date to move. Set one in Jira first.`,
    );
  }
  const current = version.releaseDate;
  const shift = daysBetween(current, proposed);
  if (shift === 0) {
    return unavailable(
      'NO_CHANGE',
      `The proposed date is the current release date (${formatDate(current)}). Choose a different date.`,
    );
  }
  if (Math.abs(shift) > MAX_RELEASE_SHIFT_DAYS) {
    return unavailable(
      'SHIFT_TOO_LARGE',
      `A what-if models at most ${String(MAX_RELEASE_SHIFT_DAYS)} days of movement. Choose a date closer to ${formatDate(current)}.`,
    );
  }

  const found = await deps.eventResolver.issuesWithVersion(version.id);
  if (!found.ok) {
    return unavailable(
      'ISSUES_UNAVAILABLE',
      'Jira did not return the issues in this release, so its impact cannot be worked out. Try again in a moment.',
    );
  }

  const notes: string[] = [];
  if (found.truncated) {
    notes.push(
      'Jira returned only the first issues in this release. Commitments that depend on the rest are not in this preview.',
    );
  }

  // Commitments that depend on any of those issues (each counted once, however many issues they share).
  const idLists = await inBatches(found.issueIds, 25, (id) => deps.links.commitmentIdsForIssue(id));
  const ids = [...new Set(idLists.flat())].sort();
  const all = (await Promise.all(ids.map((id) => deps.commitments.getById(id)))).filter(
    (c): c is Commitment => c !== null,
  );
  const open = all.filter((c) => isOpenLifecycleState(c.lifecycleState));
  const shown = open.slice(0, MAX_RELEASE_COMMITMENTS);
  if (open.length > shown.length) {
    notes.push(
      `${plural(open.length - shown.length, 'more commitment')} depend on this release but are not shown (the preview covers ${String(MAX_RELEASE_COMMITMENTS)}).`,
    );
  }
  const excluded = all.length - open.length;
  if (excluded > 0) {
    notes.push(
      `${plural(excluded, 'linked commitment')} ${excluded === 1 ? 'is' : 'are'} Draft, Fulfilled or Waived and not forecast, so ${excluded === 1 ? 'it is' : 'they are'} not included.`,
    );
  }

  const config = await loadForecastConfig(deps);
  const today = deps.clock.today();
  const subjects = await inBatches(shown, READ_BATCH, async (commitment): Promise<Subject> => {
    const links = await deps.links.listActive(commitment.id);
    const [facts, latest] = await Promise.all([
      readFacts(deps, links),
      deps.evaluations.latest(commitment.id),
    ]);
    return {
      commitment,
      links,
      facts,
      previous: latest?.status ?? 'UNKNOWN',
      previousForecast: latest?.forecastDate ?? null,
    };
  });
  const rows = subjects.map((s) => rowOf(deps, config, s, version.id, proposed, today));
  const unevaluated = rows.filter((r) => !r.evaluable).length;
  if (unevaluated > 0) {
    notes.push(
      `${plural(unevaluated, 'commitment')} could not be evaluated because Jira evidence was missing or unreadable. ${unevaluated === 1 ? 'It is' : 'They are'} listed, but counted nowhere in the totals.`,
    );
  }

  const direction = shift > 0 ? 'LATER' : 'EARLIER';
  const complete = notes.length === 0;
  const ranked = [...rows].sort(
    (x, y) =>
      Number(y.evaluable) - Number(x.evaluable) ||
      SEVERITY[y.after.status] - SEVERITY[x.after.status] ||
      (x.after.slackDays ?? Number.MAX_SAFE_INTEGER) -
        (y.after.slackDays ?? Number.MAX_SAFE_INTEGER) ||
      x.contractDate.localeCompare(y.contractDate) ||
      x.id.localeCompare(y.id),
  );
  return ok({
    state: 'READY',
    simulation: 'NOT_SAVED',
    notice: PREVIEW_ONLY_NOTICE,
    projectKey: key.value,
    version: {
      id: version.id,
      name: version.name,
      currentReleaseDate: current,
      proposedReleaseDate: proposed,
      shiftDays: shift,
      direction,
    },
    summary: summarise(rows, version.name, current, proposed, direction, complete),
    coverage: { complete, notes },
    commitments: ranked,
  });
}
