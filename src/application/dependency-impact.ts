import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import type { DateOnly } from '../domain/shared/dates';
import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, CommitmentLink, Deps } from './ports';
import { loadPortfolio } from './presentation/portfolio';
import type { Loaded } from './presentation/portfolio';
import { riskDisplay } from './presentation/status';
import { commitmentReference } from './views';

/** Distinct Jira issues read for fix versions in one view. The rest are listed as not checked. */
export const MAX_DEPENDENCY_ISSUES = 60;
/** Rows shown per table. The number left out is reported. */
const MAX_ROWS = 100;
const MAX_SEARCH = 100;

export const UNABLE = 'Unable to evaluate this area.';

/** One customer promise, as it appears under a Jira issue or a release. No money, no contract text. */
export interface DependentPromise {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly risk: EvaluationStatus | null;
  readonly forecastDate: DateOnly | null;
  readonly slackDays: number | null;
}

export interface DependencyIssueRow {
  readonly issueKey: string;
  readonly projectKey: string;
  /** OK: Jira answered. UNAVAILABLE: Jira refused or failed. NOT_CHECKED: not read (cap or outage). */
  readonly availability: 'OK' | 'UNAVAILABLE' | 'NOT_CHECKED';
  readonly jiraStatus: string | null;
  readonly fixVersions: readonly string[];
  /** Two or more promises depend on this issue. */
  readonly shared: boolean;
  readonly commitments: readonly DependentPromise[];
}

export interface DependencyVersionRow {
  readonly id: string;
  readonly name: string;
  readonly projectKey: string;
  readonly releaseDate: DateOnly | null;
  /** Shipped in Jira. A different fact from the work being resolved. */
  readonly released: boolean;
  readonly issueKeys: readonly string[];
  readonly shared: boolean;
  readonly commitments: readonly DependentPromise[];
}

export interface DependencyView {
  readonly generatedOn: DateOnly;
  readonly search: string;
  readonly byIssue: readonly DependencyIssueRow[];
  readonly byVersion: readonly DependencyVersionRow[];
  /** Work Jira answered for that sits in no release. Never filed under a made-up version. */
  readonly withoutVersion: readonly DependencyIssueRow[];
  /** Active promises with no linked Jira work, so in neither table. */
  readonly unlinked: readonly DependentPromise[];
  readonly versions: { readonly available: boolean; readonly note: string | null };
  readonly coverage: {
    readonly activeCommitments: number;
    readonly linkedIssues: number;
    readonly checkedIssues: number;
    readonly unreadableIssues: number;
    readonly skippedIssues: number;
    /** More commitments exist than the portfolio read covers. */
    readonly portfolioTruncated: boolean;
    /** Rows left out of a table by the row limit (after search). */
    readonly rowsOmitted: number;
  };
}

function searchOf(raw: unknown): string {
  const text =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)['search']
      : undefined;
  return typeof text === 'string' ? text.trim().slice(0, MAX_SEARCH) : '';
}

function promiseOf(l: Loaded): DependentPromise {
  const c = l.commitment;
  return {
    id: c.id,
    reference: commitmentReference(c.id, c.reference),
    customerName: c.customerName,
    title: c.title,
    dueDate: c.dueDate,
    risk: l.latest?.status ?? null,
    forecastDate: l.latest?.forecastDate ?? null,
    slackDays: l.latest?.slackDays ?? null,
  };
}

const urgency = (p: DependentPromise): number =>
  p.risk === null ? -1 : riskDisplay(p.risk).urgency;

/** Worst risk first, then the nearest contract date, so the promise to worry about leads. */
function byUrgency(a: DependentPromise, b: DependentPromise): number {
  return urgency(a) - urgency(b) || a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id);
}

function worst(promises: readonly DependentPromise[]): number {
  return Math.min(...promises.map(urgency));
}

/**
 * READ ONLY. Which customer promises depend on the same Jira issue or release. The issue table
 * comes from the stored links alone; releases need Jira and are bounded, and everything that could
 * not be read is counted and labelled. A promise is counted once per issue and once per release.
 */
export async function getDependencyImpact(
  deps: Deps,
  _caller: Caller,
  rawQuery: unknown,
): Promise<Result<DependencyView>> {
  const search = searchOf(rawQuery);
  const portfolio = await loadPortfolio(deps);
  const active = portfolio.items.filter((l) => l.commitment.lifecycleState === 'ACTIVE');

  const unlinked = active
    .filter((l) => l.links.length === 0)
    .map(promiseOf)
    .sort(byUrgency);

  // Issue -> promises, from the stored links.
  const issues = new Map<
    string,
    { link: CommitmentLink; promises: Map<string, DependentPromise> }
  >();
  for (const l of active) {
    const p = promiseOf(l);
    for (const link of l.links) {
      const entry = issues.get(link.issueId) ?? { link, promises: new Map() };
      entry.promises.set(p.id, p);
      issues.set(link.issueId, entry);
    }
  }

  // Read the most urgent issues first, bounded.
  const ranked = [...issues.values()].sort(
    (a, b) =>
      worst([...a.promises.values()]) - worst([...b.promises.values()]) ||
      a.link.issueKey.localeCompare(b.link.issueKey),
  );
  const toRead = ranked.slice(0, MAX_DEPENDENCY_ISSUES).map((e) => e.link);
  const skipped = ranked.length - toRead.length;

  const facts = new Map<
    string,
    {
      availability: 'OK' | 'UNAVAILABLE';
      projectKey: string;
      status: string | null;
      versions: readonly {
        id: string;
        name: string;
        released: boolean;
        releaseDate: DateOnly | null;
      }[];
    }
  >();
  let versionsAvailable = toRead.length === 0;
  if (toRead.length > 0) {
    try {
      const read = await deps.facts.read(toRead);
      if (read.outcome === 'AVAILABLE') {
        versionsAvailable = true;
        for (const i of read.issues) {
          facts.set(
            i.issueId,
            i.availability === 'OK'
              ? {
                  availability: 'OK',
                  projectKey: i.projectKey,
                  status: i.statusName ?? (i.isDone ? 'Done' : null),
                  versions: i.fixVersions,
                }
              : {
                  availability: 'UNAVAILABLE',
                  projectKey: i.issueKey.split('-')[0] ?? '',
                  status: null,
                  versions: [],
                },
          );
        }
      }
    } catch {
      deps.logger.error('dependency.facts_failed', {});
    }
  }

  const rows: DependencyIssueRow[] = ranked.map((e): DependencyIssueRow => {
    const f = facts.get(e.link.issueId);
    const promises = [...e.promises.values()].sort(byUrgency);
    return {
      issueKey: e.link.issueKey,
      projectKey: f?.projectKey ?? e.link.issueKey.split('-')[0] ?? '',
      availability: f === undefined ? 'NOT_CHECKED' : f.availability,
      jiraStatus: f?.status ?? null,
      fixVersions: (f?.versions ?? []).map((v) => v.name),
      shared: promises.length >= 2,
      commitments: promises,
    };
  });

  // Release -> promises, from what Jira reported. A promise counts once per release.
  const releases = new Map<
    string,
    {
      row: Omit<DependencyVersionRow, 'issueKeys' | 'commitments' | 'shared'>;
      keys: Set<string>;
      promises: Map<string, DependentPromise>;
    }
  >();
  for (const e of ranked) {
    const f = facts.get(e.link.issueId);
    if (f?.availability !== 'OK') continue;
    for (const v of f.versions) {
      const entry = releases.get(v.id) ?? {
        row: {
          id: v.id,
          name: v.name,
          projectKey: f.projectKey,
          releaseDate: v.releaseDate,
          released: v.released,
        },
        keys: new Set<string>(),
        promises: new Map<string, DependentPromise>(),
      };
      entry.keys.add(e.link.issueKey);
      for (const [id, p] of e.promises) entry.promises.set(id, p);
      releases.set(v.id, entry);
    }
  }
  const versionRows: DependencyVersionRow[] = [...releases.values()].map((r) => {
    const promises = [...r.promises.values()].sort(byUrgency);
    return {
      ...r.row,
      issueKeys: [...r.keys].sort(),
      shared: promises.length >= 2,
      commitments: promises,
    };
  });

  const needle = search.toLowerCase();
  const matches = (...texts: readonly string[]): boolean =>
    needle === '' || texts.some((t) => t.toLowerCase().includes(needle));
  const issueHits = rows.filter((r) => matches(r.issueKey, ...r.fixVersions));
  const versionHits = versionRows.filter((v) => matches(v.name, ...v.issueKeys));
  const missingHits = rows.filter(
    (r) => r.availability === 'OK' && r.fixVersions.length === 0 && matches(r.issueKey),
  );

  const order = <T extends { commitments: readonly DependentPromise[] }>(
    a: T,
    b: T,
    tie: string,
    other: string,
  ): number =>
    b.commitments.length - a.commitments.length ||
    worst(a.commitments) - worst(b.commitments) ||
    tie.localeCompare(other);
  versionHits.sort((a, b) => order(a, b, a.name, b.name));
  issueHits.sort((a, b) => order(a, b, a.issueKey, b.issueKey));

  const omitted =
    Math.max(0, issueHits.length - MAX_ROWS) +
    Math.max(0, versionHits.length - MAX_ROWS) +
    Math.max(0, missingHits.length - MAX_ROWS);
  const unreadable = rows.filter((r) => r.availability === 'UNAVAILABLE').length;

  return ok({
    generatedOn: deps.clock.today(),
    search,
    byIssue: issueHits.slice(0, MAX_ROWS),
    byVersion: versionHits.slice(0, MAX_ROWS),
    withoutVersion: missingHits.slice(0, MAX_ROWS),
    unlinked,
    versions: versionsAvailable
      ? { available: true, note: null }
      : { available: false, note: UNABLE },
    coverage: {
      activeCommitments: active.length,
      linkedIssues: ranked.length,
      checkedIssues: facts.size - unreadable,
      unreadableIssues: unreadable,
      skippedIssues: skipped,
      portfolioTruncated: portfolio.truncated,
      rowsOmitted: omitted,
    },
  });
}
