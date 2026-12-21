import type { EvidenceFlag } from '../domain/forecast/evidence-quality';
import type { ForecastDrift } from '../domain/forecast/forecast-drift';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import { daysBetween } from '../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import { formatDate } from './presentation/format';
import { riskDisplay } from './presentation/status';

/**
 * PROMISE PROTECTION: turns facts that Kept already stores (evaluations, links, acceptance,
 * Jira evidence, setup) into a ranked list of things a person should do today. Pure and
 * deterministic: no clock, no I/O, no LLM, no money. It decides nothing about risk; the status
 * of a promise is whatever the one forecast engine stored, and it is only read here.
 *
 * RANKING (explainable, no arbitrary score). Actions sort by, in order:
 *   1. severity   CRITICAL, HIGH, MEDIUM, LOW (rules per category, below)
 *   2. category   the order of CATEGORY_ORDER, so a date already missed outranks a missing owner
 *   3. nearest contract date among the promises the action protects
 *   4. more promises protected first
 *   5. the action id, so equal actions never swap places between runs
 * The rank is the position in that order; `rankReason` says which rule put it there.
 *
 * SEVERITY RULES
 *   PROMISE_RISK            BREACHED, AT_RISK: CRITICAL.  UNKNOWN or never evaluated: HIGH.  WATCH: MEDIUM.
 *   UNOWNED_WORK            HIGH when any promise it supports is BREACHED, AT_RISK or WATCH, else MEDIUM.
 *   WEAK_EVIDENCE           MEDIUM in that same case, else LOW.
 *   RELEASE_DEPENDENCY      HIGH when a promise on the release is BREACHED or AT_RISK, else MEDIUM.
 *   FORECAST_DETERIORATION  MEDIUM.
 *   UNLINKED                HIGH when the engine says UNPLANNED (due inside the configured window), else LOW.
 *   PENDING_ACCEPTANCE      HIGH when the customer reported a gap, else MEDIUM.
 *   UPCOMING                LOW.
 *   CONFIGURATION           HIGH when the gap blocks the product, else LOW.
 */

export type ProtectionCategory =
  | 'PROMISE_RISK'
  | 'UNOWNED_WORK'
  | 'UNLINKED'
  | 'RELEASE_DEPENDENCY'
  | 'FORECAST_DETERIORATION'
  | 'PENDING_ACCEPTANCE'
  | 'WEAK_EVIDENCE'
  | 'UPCOMING'
  | 'CONFIGURATION';

export type ProtectionSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

/** Tie-break order between categories of the same severity. */
export const CATEGORY_ORDER: readonly ProtectionCategory[] = [
  'PROMISE_RISK',
  'UNOWNED_WORK',
  'UNLINKED',
  'RELEASE_DEPENDENCY',
  'FORECAST_DETERIORATION',
  'PENDING_ACCEPTANCE',
  'WEAK_EVIDENCE',
  'UPCOMING',
  'CONFIGURATION',
];

export const CATEGORY_LABEL: Readonly<Record<ProtectionCategory, string>> = {
  PROMISE_RISK: 'Promise at risk',
  UNOWNED_WORK: 'Unowned delivery work',
  UNLINKED: 'No Jira work linked',
  RELEASE_DEPENDENCY: 'Release dependency',
  FORECAST_DETERIORATION: 'Forecast deterioration',
  PENDING_ACCEPTANCE: 'Customer acceptance',
  WEAK_EVIDENCE: 'Weak delivery evidence',
  UPCOMING: 'Upcoming contract date',
  CONFIGURATION: 'Setup',
};

const SEVERITY_ORDER: readonly ProtectionSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const SEVERITY_LABEL: Readonly<Record<ProtectionSeverity, string>> = {
  CRITICAL: 'Critical',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
};

export type AcceptanceStage =
  | 'NOT_REQUESTED'
  | 'AWAITING_RESPONSE'
  | 'GAP_REPORTED'
  | 'ACCEPTED'
  /** The JSM request is unknown or refused (ADR 0023): Kept sends nothing more until an Editor decides. */
  | 'NEEDS_EDITOR';

/** Whether the Jira evidence of a promise was read, and so whether "no flags" means anything. */
export type EvidenceReadState = 'CHECKED' | 'PARTIAL' | 'NOT_CHECKED' | 'UNAVAILABLE';

export interface ProtectionPromise {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly ownerAccountId: string;
  /** The contract date, never replaced by a forecast. */
  readonly dueDate: DateOnly;
  readonly lifecycle: 'ACTIVE' | 'DELIVERED_PENDING_ACCEPTANCE';
  /** The stored engine status; null when the promise was never evaluated. */
  readonly status: EvaluationStatus | null;
  readonly slackDays: number | null;
  readonly forecastDate: DateOnly | null;
  readonly evaluatedAt: IsoInstant | null;
  readonly evaluatedOn: DateOnly | null;
  readonly unknownDetail: string | null;
  readonly issueKeys: readonly string[];
  /** Fix-version dates that drove the stored forecast. */
  readonly releaseDrivers: readonly {
    readonly issueKey: string;
    readonly label: string;
    readonly date: DateOnly;
  }[];
  readonly drift: ForecastDrift | null;
  readonly acceptance: AcceptanceStage;
  readonly evidence: {
    readonly state: EvidenceReadState;
    readonly flags: readonly EvidenceFlag[];
  };
}

export interface ConfigGap {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly target: 'settings' | 'automation';
  /** The product cannot do its job until this is fixed. */
  readonly blocking: boolean;
}

export interface ProtectionInput {
  readonly today: DateOnly;
  readonly riskMarginDays: number;
  /** The configured window inside which a promise counts as "due soon". */
  readonly unplannedWindowDays: number;
  readonly promises: readonly ProtectionPromise[];
  readonly configGaps: readonly ConfigGap[];
}

export interface ProtectionPromiseRef {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly risk: EvaluationStatus | null;
  /** Days of room before the contract date, from the stored forecast; null when none. */
  readonly slackDays: number | null;
  readonly ownerAccountId: string;
}

export type ProtectionTarget =
  | { readonly kind: 'commitment'; readonly id: string; readonly label: string }
  | { readonly kind: 'jira-issue'; readonly issueKey: string; readonly label: string }
  | { readonly kind: 'release'; readonly projectKey: string; readonly label: string }
  | { readonly kind: 'settings'; readonly label: string }
  | { readonly kind: 'automation'; readonly label: string };

export type Freshness = 'TODAY' | 'EARLIER' | 'NOT_EVALUATED' | 'NOT_APPLICABLE';

export interface ProtectionAction {
  /** `CATEGORY:entity`, stable between runs for the same underlying fact. */
  readonly id: string;
  readonly category: ProtectionCategory;
  readonly severity: ProtectionSeverity;
  readonly rank: number;
  readonly rankReason: string;
  readonly title: string;
  readonly explanation: string;
  readonly recommendation: string;
  /** A caveat the person should read with the action (what was not checked, what is not simulated). */
  readonly note: string | null;
  readonly promises: readonly ProtectionPromiseRef[];
  readonly issueKeys: readonly string[];
  /** Distinct owners of the promises, as account ids. The screen resolves names. */
  readonly owners: readonly string[];
  /** When the oldest evaluation behind the action was computed. */
  readonly evidenceAt: IsoInstant | null;
  /** That evaluation's calendar day in the installation time zone. */
  readonly evidenceOn: DateOnly | null;
  readonly freshness: Freshness;
  readonly target: ProtectionTarget;
}

type Draft = Omit<ProtectionAction, 'rank' | 'rankReason'>;

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;
const DANGER: readonly (EvaluationStatus | null)[] = ['BREACHED', 'AT_RISK', 'WATCH'];
const RISK_RANK: Readonly<Partial<Record<EvaluationStatus, number>>> = {
  ON_TRACK: 0,
  WATCH: 1,
  AT_RISK: 2,
  BREACHED: 3,
};

function refOf(p: ProtectionPromise): ProtectionPromiseRef {
  return {
    id: p.id,
    reference: p.reference,
    customerName: p.customerName,
    title: p.title,
    dueDate: p.dueDate,
    risk: p.status,
    slackDays: p.slackDays,
    ownerAccountId: p.ownerAccountId,
  };
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function assemble(
  base: Omit<
    Draft,
    'promises' | 'owners' | 'evidenceAt' | 'evidenceOn' | 'freshness' | 'issueKeys'
  >,
  members: readonly ProtectionPromise[],
  today: DateOnly,
  issueKeys: readonly string[],
): Draft {
  const seen = new Set<string>();
  const distinct = members.filter((p) => !seen.has(p.id) && seen.add(p.id));
  distinct.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
  const stamps = distinct.map((p) => p.evaluatedAt);
  const missing = stamps.some((s) => s === null);
  const oldest = missing
    ? null
    : ([...(stamps as IsoInstant[])].sort((a, b) => a.localeCompare(b))[0] ?? null);
  const stalest = distinct.find((p) => p.evaluatedAt === oldest);
  const freshness: Freshness =
    distinct.length === 0
      ? 'NOT_APPLICABLE'
      : oldest === null
        ? 'NOT_EVALUATED'
        : stalest?.evaluatedOn === today
          ? 'TODAY'
          : 'EARLIER';
  return {
    ...base,
    promises: distinct.map(refOf),
    issueKeys: unique(issueKeys).sort(),
    owners: unique(distinct.map((p) => p.ownerAccountId).filter((o) => o.length > 0)).sort(),
    evidenceAt: oldest,
    evidenceOn: stalest?.evaluatedOn ?? null,
    freshness,
  };
}

function refs(members: readonly ProtectionPromise[]): string {
  return unique(members.map((p) => p.reference)).join(', ');
}

const commitmentTarget = (p: ProtectionPromise, label: string): ProtectionTarget => ({
  kind: 'commitment',
  id: p.id,
  label,
});

// ---- deterioration of the stored forecast ----------------------------------------------------

interface Deterioration {
  readonly text: string;
  readonly days: number;
}

/** A forecast that is later than the first stored one, or a worse risk state. Repeats do not count. */
function deteriorationOf(d: ForecastDrift | null): Deterioration | null {
  if (d?.state !== 'TRACKED' || d.baseline === null || d.latest === null) return null;
  const days = d.netDays ?? 0;
  const from = RISK_RANK[d.baseline.status];
  const to = RISK_RANK[d.latest.status];
  const worse = from !== undefined && to !== undefined && to > from;
  if (days <= 0 && !worse) return null;
  const parts: string[] = [];
  if (days > 0 && d.baseline.forecastDate !== null && d.latest.forecastDate !== null) {
    parts.push(
      `The forecast moved ${plural(days, 'day')} later (${formatDate(d.baseline.forecastDate)} to ${formatDate(d.latest.forecastDate)}).`,
    );
  }
  if (worse) {
    parts.push(
      `Risk moved from ${riskDisplay(d.baseline.status).label} to ${riskDisplay(d.latest.status).label}.`,
    );
  }
  return { text: parts.join(' '), days };
}

// ---- one promise at a time --------------------------------------------------------------------

function riskAction(p: ProtectionPromise, today: DateOnly, marginDays: number): Draft | null {
  const linked = p.issueKeys.length > 0;
  const moved = deteriorationOf(p.drift);
  let severity: ProtectionSeverity;
  let title: string;
  let explanation: string;
  let recommendation: string;
  switch (p.status) {
    case 'BREACHED':
      severity = 'CRITICAL';
      title = 'Contract date passed';
      explanation = `The contract date ${formatDate(p.dueDate)} passed ${plural(daysBetween(p.dueDate, today), 'day')} ago and the linked work is not delivered.`;
      recommendation =
        'Agree a recovery date with the customer, or renegotiate the commitment with a recorded reason.';
      break;
    case 'AT_RISK': {
      severity = 'CRITICAL';
      title = 'Forecast is after the contract date';
      const late = p.slackDays === null ? null : -p.slackDays;
      explanation =
        p.forecastDate !== null && late !== null && late > 0
          ? `The forecast ${formatDate(p.forecastDate)} is ${plural(late, 'day')} after the contract date ${formatDate(p.dueDate)}.`
          : `The forecast is after the contract date ${formatDate(p.dueDate)}.`;
      recommendation =
        'Review the delivery plan with the owner, or renegotiate the date before it is missed.';
      break;
    }
    case 'WATCH':
      severity = 'MEDIUM';
      title = 'Little room before the contract date';
      explanation =
        p.slackDays === null
          ? `The promise has less room than the ${plural(marginDays, 'day')} risk margin.`
          : `Only ${plural(p.slackDays, 'day')} of room before the contract date, under the ${plural(marginDays, 'day')} risk margin.`;
      recommendation = 'Check the remaining work and preview what a slip would do.';
      break;
    case 'UNKNOWN':
      if (!linked) return null;
      severity = 'HIGH';
      title = 'Kept could not evaluate this promise';
      explanation =
        p.unknownDetail === null
          ? 'The linked Jira work could not be read, so the promise cannot be called healthy.'
          : `The linked Jira work could not be read: ${p.unknownDetail}`;
      recommendation = 'Open the promise and check the linked Jira work is still accessible.';
      break;
    case null:
      if (!linked) return null;
      severity = 'HIGH';
      title = 'Not evaluated yet';
      explanation = 'This active promise has no stored evaluation, so its risk is not known.';
      recommendation = 'Open the promise and re-evaluate it.';
      break;
    default:
      return null;
  }
  if (moved !== null && severity === 'CRITICAL') explanation += ` ${moved.text}`;
  return assemble(
    {
      id: `PROMISE_RISK:${p.id}`,
      category: 'PROMISE_RISK',
      severity,
      title,
      explanation,
      recommendation,
      note: null,
      target: commitmentTarget(p, 'Open promise'),
    },
    [p],
    today,
    p.issueKeys,
  );
}

function deteriorationAction(p: ProtectionPromise, today: DateOnly): Draft | null {
  if (p.status === 'BREACHED' || p.status === 'AT_RISK') return null; // folded into its risk action
  const moved = deteriorationOf(p.drift);
  if (moved === null) return null;
  return assemble(
    {
      id: `FORECAST_DETERIORATION:${p.id}`,
      category: 'FORECAST_DETERIORATION',
      severity: 'MEDIUM',
      title: 'Forecast has been getting worse',
      explanation: moved.text,
      recommendation: 'Review the forecast drift and the Jira evidence behind it.',
      note: `Based on the ${plural(p.drift?.evaluationRuns ?? 0, 'stored evaluation')} read for this promise.`,
      target: commitmentTarget(p, 'Review drift'),
    },
    [p],
    today,
    p.issueKeys,
  );
}

function upcomingAction(p: ProtectionPromise, today: DateOnly, windowDays: number): Draft | null {
  if (p.status !== 'ON_TRACK' || p.issueKeys.length === 0) return null;
  const left = daysBetween(today, p.dueDate);
  if (left < 0 || left > windowDays) return null;
  return assemble(
    {
      id: `UPCOMING:${p.id}`,
      category: 'UPCOMING',
      severity: 'LOW',
      title: 'Contract date is approaching',
      explanation: `The contract date ${formatDate(p.dueDate)} is in ${plural(left, 'day')}. The stored forecast is on track.`,
      recommendation: 'Review the delivery forecast and confirm the remaining work.',
      note: null,
      target: commitmentTarget(p, 'Review forecast'),
    },
    [p],
    today,
    p.issueKeys,
  );
}

function unlinkedAction(p: ProtectionPromise, today: DateOnly): Draft | null {
  if (p.issueKeys.length > 0) return null;
  const planned = p.status === 'UNPLANNED';
  return assemble(
    {
      id: `UNLINKED:${p.id}`,
      category: 'UNLINKED',
      severity: planned ? 'HIGH' : 'LOW',
      title: 'No Jira work is linked',
      explanation: planned
        ? `Nothing delivers this promise in Jira and the contract date ${formatDate(p.dueDate)} is inside the planning window.`
        : `Nothing delivers this promise in Jira yet. The contract date is ${formatDate(p.dueDate)}.`,
      recommendation: 'Link the Jira work that delivers this promise.',
      note: null,
      target: commitmentTarget(p, 'Link Jira work'),
    },
    [p],
    today,
    [],
  );
}

const ACCEPTANCE_TEXT: Readonly<Record<Exclude<AcceptanceStage, 'ACCEPTED'>, [string, string]>> = {
  GAP_REPORTED: [
    'The customer reported a gap',
    'The customer says the delivery does not meet the promise. The promise stays open.',
  ],
  AWAITING_RESPONSE: [
    'Waiting for the customer to respond',
    'The delivery was sent for confirmation and the customer has not answered.',
  ],
  NEEDS_EDITOR: [
    'The acceptance request needs an Editor',
    'Kept could not confirm that the customer was asked, and it sends nothing more by itself.',
  ],
  NOT_REQUESTED: [
    'Acceptance has not been requested',
    'The work is delivered, but no confirmation request has reached the customer.',
  ],
};

/** An ACTIVE promise whose customer reported a gap and that waits for redelivery (ADR 0022). */
const HELD_GAP_TEXT: readonly [string, string, string] = [
  'The customer reported a gap',
  'The customer says the delivery does not meet the promise. Kept will not ask again until the linked work is delivered again.',
  'Fix the gap, then reopen and complete the linked work again, or mark the promise ready for re-acceptance on its detail page.',
];

function acceptanceAction(p: ProtectionPromise, today: DateOnly): Draft | null {
  const held = p.lifecycle === 'ACTIVE' && p.acceptance === 'GAP_REPORTED';
  if (!held && p.lifecycle !== 'DELIVERED_PENDING_ACCEPTANCE') return null;
  if (p.acceptance === 'ACCEPTED') return null;
  const [title, explanation] = held ? HELD_GAP_TEXT : ACCEPTANCE_TEXT[p.acceptance];
  return assemble(
    {
      id: `PENDING_ACCEPTANCE:${p.id}`,
      category: 'PENDING_ACCEPTANCE',
      severity:
        p.acceptance === 'GAP_REPORTED' || p.acceptance === 'NEEDS_EDITOR' ? 'HIGH' : 'MEDIUM',
      title,
      explanation,
      recommendation: held
        ? HELD_GAP_TEXT[2]
        : p.acceptance === 'GAP_REPORTED'
          ? "Read the customer's note and decide how to close the gap."
          : p.acceptance === 'NEEDS_EDITOR'
            ? 'Open the promise, search the service desk for the request, then link it or raise a new one.'
            : 'Check the acceptance request in the JSM portal. Only the customer can confirm it.',
      note: null,
      target: commitmentTarget(p, 'Review acceptance'),
    },
    [p],
    today,
    p.issueKeys,
  );
}

// ---- grouped by the shared thing -------------------------------------------------------------

function evidenceActions(promises: readonly ProtectionPromise[], today: DateOnly): Draft[] {
  const byIssue = new Map<string, { flags: EvidenceFlag[]; members: ProtectionPromise[] }>();
  for (const p of promises) {
    if (p.lifecycle !== 'ACTIVE') continue;
    if (p.evidence.state !== 'CHECKED' && p.evidence.state !== 'PARTIAL') continue;
    for (const f of p.evidence.flags) {
      const entry = byIssue.get(f.issueKey) ?? { flags: [], members: [] };
      if (!entry.flags.some((x) => x.kind === f.kind)) entry.flags.push(f);
      if (!entry.members.includes(p)) entry.members.push(p);
      byIssue.set(f.issueKey, entry);
    }
  }
  const out: Draft[] = [];
  for (const [issueKey, { flags, members }] of byIssue) {
    const hot = members.some((m) => DANGER.includes(m.status));
    const supports = `${issueKey} supports ${plural(unique(members.map((m) => m.id)).length, 'promise')}: ${refs(members)}.`;
    const unassigned = flags.some((f) => f.kind === 'UNASSIGNED');
    const rest = flags.filter((f) => f.kind !== 'UNASSIGNED');
    if (unassigned) {
      out.push(
        assemble(
          {
            id: `UNOWNED_WORK:${issueKey}`,
            category: 'UNOWNED_WORK',
            severity: hot ? 'HIGH' : 'MEDIUM',
            title: `${issueKey} has no assignee`,
            explanation: `Nobody is assigned to this delivery work. ${supports}`,
            recommendation: 'Assign an owner in Jira so someone is accountable for the delivery.',
            note: null,
            target: { kind: 'jira-issue', issueKey, label: `Open ${issueKey} in Jira` },
          },
          members,
          today,
          [issueKey],
        ),
      );
    }
    if (rest.length > 0) {
      out.push(
        assemble(
          {
            id: `WEAK_EVIDENCE:${issueKey}`,
            category: 'WEAK_EVIDENCE',
            severity: hot ? 'MEDIUM' : 'LOW',
            title: `Weak delivery evidence on ${issueKey}`,
            explanation: `${rest.map((f) => f.value).join('; ')}. ${supports}`,
            recommendation:
              'Review the Jira issue: plan it into a release, update it, or confirm it shipped.',
            note: null,
            target: { kind: 'jira-issue', issueKey, label: `Open ${issueKey} in Jira` },
          },
          members,
          today,
          [issueKey],
        ),
      );
    }
  }
  return out;
}

function releaseActions(promises: readonly ProtectionPromise[], today: DateOnly): Draft[] {
  const groups = new Map<
    string,
    { label: string; date: DateOnly; members: ProtectionPromise[]; keys: string[] }
  >();
  for (const p of promises) {
    if (p.lifecycle !== 'ACTIVE') continue;
    for (const d of p.releaseDrivers) {
      const id = `${d.label}|${d.date}`;
      const g = groups.get(id) ?? { label: d.label, date: d.date, members: [], keys: [] };
      if (!g.members.includes(p)) g.members.push(p);
      g.keys.push(d.issueKey);
      groups.set(id, g);
    }
  }
  const out: Draft[] = [];
  for (const [id, g] of groups) {
    // Only a release that already threatens something is an action; a calm one is just context.
    if (!g.members.some((m) => DANGER.includes(m.status))) continue;
    const keys = unique(g.keys).sort();
    const project = keys[0]?.split('-')[0] ?? '';
    const severe = g.members.some((m) => m.status === 'BREACHED' || m.status === 'AT_RISK');
    out.push(
      assemble(
        {
          id: `RELEASE_DEPENDENCY:${id}`,
          category: 'RELEASE_DEPENDENCY',
          severity: severe ? 'HIGH' : 'MEDIUM',
          title: `Release ${g.label} carries ${plural(unique(g.members.map((m) => m.id)).length, 'customer promise')}`,
          explanation: `The stored forecast of these promises follows release ${g.label}, dated ${formatDate(g.date)}. A slip of that release moves their forecasts. Room before each contract date is shown per promise.`,
          recommendation: 'Preview a slip of this release to see which promises would be hurt.',
          note: 'No slip is simulated here. Open release impact to preview one; nothing is saved.',
          target: { kind: 'release', projectKey: project, label: 'Preview a release slip' },
        },
        g.members,
        today,
        keys,
      ),
    );
  }
  return out;
}

function configActions(gaps: readonly ConfigGap[]): Draft[] {
  return gaps.map((g): Draft => ({
    id: `CONFIGURATION:${g.key}`,
    category: 'CONFIGURATION',
    severity: g.blocking ? 'HIGH' : 'LOW',
    title: g.title,
    explanation: g.detail,
    recommendation:
      g.target === 'settings'
        ? 'Open Settings and finish this step.'
        : 'Open Automation to see what failed.',
    note: null,
    promises: [],
    issueKeys: [],
    owners: [],
    evidenceAt: null,
    evidenceOn: null,
    freshness: 'NOT_APPLICABLE',
    target:
      g.target === 'settings'
        ? { kind: 'settings', label: 'Open Settings' }
        : { kind: 'automation', label: 'Open Automation' },
  }));
}

// ---- ranking ----------------------------------------------------------------------------------

function nearestDue(a: Draft): string {
  return a.promises.reduce((min, p) => (p.dueDate < min ? p.dueDate : min), '9999-12-31');
}

/** The ranked, de-duplicated list of what needs doing. An empty list means nothing was found. */
export function rankProtectionActions(input: ProtectionInput): ProtectionAction[] {
  const { today, promises } = input;
  const drafts: Draft[] = [];
  for (const p of promises) {
    if (p.lifecycle === 'ACTIVE') {
      for (const d of [
        riskAction(p, today, input.riskMarginDays),
        deteriorationAction(p, today),
        upcomingAction(p, today, input.unplannedWindowDays),
        unlinkedAction(p, today),
        // Only a promise held after a customer's gap report yields one (ADR 0022).
        acceptanceAction(p, today),
      ]) {
        if (d !== null) drafts.push(d);
      }
    } else {
      const d = acceptanceAction(p, today);
      if (d !== null) drafts.push(d);
    }
  }
  drafts.push(...evidenceActions(promises, today));
  drafts.push(...releaseActions(promises, today));
  drafts.push(...configActions(input.configGaps));

  drafts.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) ||
      nearestDue(a).localeCompare(nearestDue(b)) ||
      b.promises.length - a.promises.length ||
      a.id.localeCompare(b.id),
  );
  return drafts.map((d, i): ProtectionAction => {
    const due = nearestDue(d);
    const when =
      due === '9999-12-31' ? '' : `, nearest contract date ${formatDate(due as DateOnly)}`;
    return {
      ...d,
      rank: i + 1,
      rankReason: `${SEVERITY_LABEL[d.severity]} severity, ${CATEGORY_LABEL[d.category].toLowerCase()}${when}`,
    };
  });
}
