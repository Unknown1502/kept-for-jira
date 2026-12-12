import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import { computeExposure } from '../domain/forecast/exposure';
import type { ExposureItem } from '../domain/forecast/exposure';
import { evaluate } from '../domain/forecast/evaluation-outcome';
import type {
  EvaluationOutcome,
  NextAction,
  ReasonCode,
} from '../domain/forecast/evaluation-outcome';
import type {
  DeliveryFacts,
  EvaluationStatus,
  ForecastConfig,
  LinkedIssueFact,
} from '../domain/forecast/forecast.types';
import { rankBySlack } from '../domain/forecast/slack-ranking';
import { applyDelay, issueDeliveryDate, MAX_SLIP_DAYS } from '../domain/forecast/simulate-slip';
import { addDays, daysBetween, parseDateOnly } from '../domain/shared/dates';
import type { DateOnly } from '../domain/shared/dates';
import { validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, CommitmentLink, Deps } from './ports';
import { isEditor, loadForecastConfig } from './support';
import { commitmentReference } from './views';

/**
 * THE HOST ISSUE. Supplied by the platform invocation context (see `functions/resolver.ts`), never
 * by a request payload: a caller cannot ask about an issue the panel is not open on.
 */
export interface HostIssue {
  readonly issueId: string;
  readonly issueKey: string;
}

/** Commitments shown per issue. Beyond it the view says so rather than silently dropping rows. */
export const MAX_COMMITMENTS_PER_ISSUE = 25;

export interface IssueCommitmentRow {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly lifecycleState: LifecycleState;
  /** How the host issue is linked to this promise. */
  readonly role: CommitmentLink['role'];
  readonly status: EvaluationStatus;
  readonly forecastDate: DateOnly | null;
  /** Signed: positive = forecast before the promise, 0 = on the day, negative = after (late). */
  readonly slackDays: number | null;
  readonly reasonCodes: readonly ReasonCode[];
  readonly explanation: string;
  readonly nextAction: NextAction;
  /** Whether every linked issue was read: PARTIAL/UNAVAILABLE never means healthy. */
  readonly evidence: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
  /** Editors only. The key is ABSENT (not null) for everyone else. */
  readonly arr?: number;
}

export interface HostIssueState {
  readonly state: 'OK' | 'UNAVAILABLE' | 'NOT_LINKED_FACTS';
  readonly reason: string | null;
  readonly isDone: boolean | null;
  readonly openChildCount: number | null;
  readonly childrenTruncated: boolean;
}

export interface IssueContextView {
  readonly issueKey: string;
  readonly commitments: readonly IssueCommitmentRow[];
  readonly ranking: 'LEAST_SLACK_FIRST';
  /** Linked commitments that are not open (draft, fulfilled, waived) and therefore not listed. */
  readonly closedCount: number;
  readonly commitmentsTruncated: boolean;
  readonly hostIssue: HostIssueState;
  /** Editors only: ARR of the listed commitments that are AT_RISK or BREACHED. Key absent otherwise. */
  readonly exposedArr?: number;
}

interface Loaded {
  readonly commitment: Commitment;
  readonly links: readonly CommitmentLink[];
  readonly facts: DeliveryFacts;
  readonly previousStatus: EvaluationStatus;
  readonly previousForecast: DateOnly | null;
}

interface Affected {
  readonly loaded: readonly Loaded[];
  readonly closedCount: number;
  readonly truncated: boolean;
  readonly config: ForecastConfig;
}

async function readFacts(deps: Deps, links: readonly CommitmentLink[]): Promise<DeliveryFacts> {
  try {
    return await deps.facts.read(links);
  } catch {
    deps.logger.error('issue_context.facts_failed', {});
    return {
      outcome: 'UNAVAILABLE',
      fetchedAt: deps.clock.now(),
      reason: 'FETCH_FAILED',
      detail: 'Jira delivery facts could not be read.',
    };
  }
}

/** READ ONLY. Finds the open commitments linked to the host issue and reads fresh Jira facts. */
async function loadAffected(deps: Deps, host: HostIssue): Promise<Affected> {
  const ids = [...new Set(await deps.links.commitmentIdsForIssue(host.issueId))].sort();
  const all = (await Promise.all(ids.map((id) => deps.commitments.getById(id)))).filter(
    (c): c is Commitment => c !== null,
  );
  const open = all.filter((c) => isOpenLifecycleState(c.lifecycleState));
  const shown = open.slice(0, MAX_COMMITMENTS_PER_ISSUE);
  const config = await loadForecastConfig(deps);
  const loaded = await Promise.all(
    shown.map(async (commitment): Promise<Loaded> => {
      const links = await deps.links.listActive(commitment.id);
      const [facts, latest] = await Promise.all([
        readFacts(deps, links),
        deps.evaluations.latest(commitment.id),
      ]);
      return {
        commitment,
        links,
        facts,
        previousStatus: latest?.status ?? 'UNKNOWN',
        previousForecast: latest?.forecastDate ?? null,
      };
    }),
  );
  return {
    loaded,
    closedCount: all.length - open.length,
    truncated: open.length > shown.length,
    config,
  };
}

function evaluateWith(
  deps: Deps,
  config: ForecastConfig,
  l: Loaded,
  facts: DeliveryFacts,
  previousStatus: EvaluationStatus,
): Result<EvaluationOutcome> {
  return evaluate({
    commitment: l.commitment,
    facts,
    clock: { today: deps.clock.today(), now: deps.clock.now() },
    config,
    previousStatus,
    previousForecastDate: l.previousForecast,
  });
}

function evidenceOf(facts: DeliveryFacts): IssueCommitmentRow['evidence'] {
  if (facts.outcome !== 'AVAILABLE') return 'UNAVAILABLE';
  if (facts.issues.length === 0) return 'COMPLETE';
  const unavailable = facts.issues.filter((i) => i.availability === 'UNAVAILABLE').length;
  const truncated = facts.issues.some((i) => i.availability === 'OK' && i.childrenTruncated);
  if (unavailable === facts.issues.length) return 'UNAVAILABLE';
  return unavailable > 0 || truncated ? 'PARTIAL' : 'COMPLETE';
}

function roleOf(l: Loaded, host: HostIssue): CommitmentLink['role'] {
  return l.links.find((link) => link.issueId === host.issueId)?.role ?? 'SUPPORTING';
}

function hostIssueState(affected: Affected, host: HostIssue): HostIssueState {
  const facts = affected.loaded
    .map((l) => l.facts)
    .find(
      (f): f is Extract<DeliveryFacts, { outcome: 'AVAILABLE' }> =>
        f.outcome === 'AVAILABLE' && f.issues.some((i) => i.issueId === host.issueId),
    );
  if (facts === undefined) {
    const failure = affected.loaded.find((l) => l.facts.outcome === 'UNAVAILABLE');
    return {
      state: failure === undefined ? 'NOT_LINKED_FACTS' : 'UNAVAILABLE',
      reason: failure?.facts.outcome === 'UNAVAILABLE' ? failure.facts.reason : null,
      isDone: null,
      openChildCount: null,
      childrenTruncated: false,
    };
  }
  const issue = facts.issues.find((i): i is LinkedIssueFact => i.issueId === host.issueId);
  if (issue === undefined || issue.availability === 'UNAVAILABLE') {
    return {
      state: 'UNAVAILABLE',
      reason: issue?.availability === 'UNAVAILABLE' ? issue.reason : null,
      isDone: null,
      openChildCount: null,
      childrenTruncated: false,
    };
  }
  return {
    state: 'OK',
    reason: null,
    isDone: issue.isDone,
    openChildCount: issue.openChildCount,
    childrenTruncated: issue.childrenTruncated,
  };
}

function exposureOf(rows: readonly { commitment: Commitment; status: EvaluationStatus }[]): number {
  const items: ExposureItem[] = rows.map(({ commitment, status }) => ({
    commitmentId: commitment.id,
    customerKey: commitment.customerKey,
    customerName: commitment.customerName,
    dueDate: commitment.dueDate,
    arr: commitment.arr,
    lifecycleState: commitment.lifecycleState,
    riskStatus: status,
    isSynthetic: commitment.isSynthetic,
  }));
  const summary = computeExposure(items, { includeSynthetic: true });
  if (!summary.ok) throw summary.error;
  return summary.value.totalExposedMinor;
}

/**
 * The Jira issue panel: every open promise that depends on the host issue, each evaluated
 * independently against ITS OWN contractual date with fresh Jira facts, ranked least slack first.
 * Strictly read-only: it evaluates but never stores, audits, notifies or enqueues.
 */
export async function getIssueContext(
  deps: Deps,
  caller: Caller,
  host: HostIssue,
): Promise<Result<IssueContextView>> {
  const editor = await isEditor(deps, caller);
  const affected = await loadAffected(deps, host);

  const rows: { row: IssueCommitmentRow; commitment: Commitment }[] = [];
  for (const l of affected.loaded) {
    const outcome = evaluateWith(deps, affected.config, l, l.facts, l.previousStatus);
    if (!outcome.ok) return outcome;
    const o = outcome.value;
    const base: IssueCommitmentRow = {
      id: l.commitment.id,
      reference: commitmentReference(l.commitment.id),
      customerName: l.commitment.customerName,
      title: l.commitment.title,
      dueDate: l.commitment.dueDate,
      lifecycleState: l.commitment.lifecycleState,
      role: roleOf(l, host),
      status: o.newStatus,
      forecastDate: o.forecastDate,
      slackDays: o.slackDays,
      reasonCodes: o.reasonCodes,
      explanation: o.explanation,
      nextAction: o.requiredNextAction,
      evidence: evidenceOf(l.facts),
    };
    // Allowlist redaction: the ARR key exists only in the editor shape.
    rows.push({
      row: editor ? { ...base, arr: l.commitment.arr } : base,
      commitment: l.commitment,
    });
  }

  const ranked = rankBySlack(
    rows.map((r) => r.row),
    (r) => r,
  );
  const view: IssueContextView = {
    issueKey: host.issueKey,
    commitments: ranked,
    ranking: 'LEAST_SLACK_FIRST',
    closedCount: affected.closedCount,
    commitmentsTruncated: affected.truncated,
    hostIssue: hostIssueState(affected, host),
  };
  if (!editor) return ok(view);
  return ok({
    ...view,
    exposedArr: exposureOf(rows.map((r) => ({ commitment: r.commitment, status: r.row.status }))),
  });
}

// ---------------------------------------------------------------------------------------------
// simulate-slip
// ---------------------------------------------------------------------------------------------

export interface SimulationSide {
  readonly status: EvaluationStatus;
  readonly forecastDate: DateOnly | null;
  readonly slackDays: number | null;
  readonly explanation: string;
}

export interface SimulatedCommitment {
  readonly id: string;
  readonly reference: string;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly before: SimulationSide;
  readonly after: SimulationSide & {
    readonly reasonCodes: readonly ReasonCode[];
    readonly nextAction: NextAction;
  };
  readonly statusChanged: boolean;
  /** `after - before` slack in days (negative = less room); null if either side is unknown. */
  readonly slackChangeDays: number | null;
  /** Editors only; absent otherwise. */
  readonly arr?: number;
}

export interface SimulationResult {
  /** Literal marker so no consumer can mistake this for persisted data. */
  readonly simulation: 'NOT_SAVED';
  readonly issueKey: string;
  readonly delayDays: number;
  readonly currentDeliveryDate: DateOnly | null;
  readonly hypotheticalDeliveryDate: DateOnly | null;
  readonly affectedCommitmentIds: readonly string[];
  readonly commitments: readonly SimulatedCommitment[];
  readonly worsenedCount: number;
  readonly explanation: string;
  /** Editors only: AT_RISK/BREACHED ARR before and after, and the change. Absent otherwise. */
  readonly exposure?: {
    readonly beforeMinor: number;
    readonly afterMinor: number;
    readonly changeMinor: number;
  };
}

export interface SlipInput {
  readonly delayDays?: unknown;
  readonly deliveryDate?: unknown;
}

const SEVERITY: Readonly<Record<EvaluationStatus, number>> = {
  DELIVERED: 0,
  ON_TRACK: 1,
  WATCH: 2,
  UNPLANNED: 3,
  UNKNOWN: 4,
  AT_RISK: 5,
  BREACHED: 6,
};

function side(o: EvaluationOutcome): SimulationSide {
  return {
    status: o.newStatus,
    forecastDate: o.forecastDate,
    slackDays: o.slackDays,
    explanation: o.explanation,
  };
}

/**
 * What if the host issue's delivery slipped? Accepts exactly one of `delayDays` (0-365) or
 * `deliveryDate` (a date on or after the issue's current delivery date, at most a year later).
 *
 * PURE with respect to Kept and Jira: it reads the ledger and Jira, evaluates the real facts and a
 * delayed copy of them with the one engine (`evaluate`), and returns both. It never writes a
 * commitment, evaluation, audit event, outbox slot, entity property or Jira field, never enqueues,
 * notifies or changes a lifecycle state, and stores nothing. The result is deterministic for the
 * same facts, clock and settings. ARR is omitted entirely unless the caller is an editor.
 */
export async function simulateSlip(
  deps: Deps,
  caller: Caller,
  host: HostIssue,
  input: unknown,
): Promise<Result<SimulationResult>> {
  const raw = typeof input === 'object' && input !== null ? (input as SlipInput) : {};
  const hasDelay = raw.delayDays !== undefined;
  const hasDate = raw.deliveryDate !== undefined;
  if (hasDelay === hasDate) {
    return err(validationError('delayDays', 'Provide either delayDays or deliveryDate.'));
  }
  let delay = 0;
  let wantedDate: DateOnly | null = null;
  if (hasDelay) {
    const d = raw.delayDays;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > MAX_SLIP_DAYS) {
      return err(
        validationError(
          'delayDays',
          `Use a whole number of days from 0 to ${String(MAX_SLIP_DAYS)}.`,
        ),
      );
    }
    delay = d;
  } else {
    const parsed = typeof raw.deliveryDate === 'string' ? parseDateOnly(raw.deliveryDate) : null;
    if (!parsed?.ok) {
      return err(validationError('deliveryDate', 'Use a calendar date such as 2027-02-12.'));
    }
    wantedDate = parsed.value;
  }

  const editor = await isEditor(deps, caller);
  const affected = await loadAffected(deps, host);

  // The issue's current delivery date, from the facts (the same drivers the engine uses).
  let current: DateOnly | null = null;
  for (const l of affected.loaded) {
    const date = issueDeliveryDate(l.facts, host.issueId);
    if (date !== null && (current === null || date > current)) current = date;
  }
  if (wantedDate !== null) {
    if (current === null) {
      return err(
        validationError('deliveryDate', 'This issue has no delivery dates to move; use a delay.'),
      );
    }
    delay = daysBetween(current, wantedDate);
    if (delay < 0 || delay > MAX_SLIP_DAYS) {
      return err(
        validationError(
          'deliveryDate',
          `Pick a date between ${current} and a year after it (a what-if only models a delay).`,
        ),
      );
    }
  }

  const simulated: SimulatedCommitment[] = [];
  const pairs: { commitment: Commitment; before: EvaluationStatus; after: EvaluationStatus }[] = [];
  for (const l of affected.loaded) {
    const before = evaluateWith(deps, affected.config, l, l.facts, l.previousStatus);
    if (!before.ok) return before;
    const delayed = applyDelay(l.facts, host.issueId, delay);
    const after = evaluateWith(deps, affected.config, l, delayed, before.value.newStatus);
    if (!after.ok) return after;
    const b = before.value;
    const a = after.value;
    const base: SimulatedCommitment = {
      id: l.commitment.id,
      reference: commitmentReference(l.commitment.id),
      customerName: l.commitment.customerName,
      title: l.commitment.title,
      dueDate: l.commitment.dueDate,
      before: side(b),
      after: { ...side(a), reasonCodes: a.reasonCodes, nextAction: a.requiredNextAction },
      statusChanged: a.newStatus !== b.newStatus,
      slackChangeDays:
        a.slackDays === null || b.slackDays === null ? null : a.slackDays - b.slackDays,
    };
    simulated.push(editor ? { ...base, arr: l.commitment.arr } : base);
    pairs.push({ commitment: l.commitment, before: b.newStatus, after: a.newStatus });
  }

  // Rank by the slack AFTER the delay: the order in which the owner would have to act.
  const ranked = rankBySlack(simulated, (r) => ({
    id: r.id,
    dueDate: r.dueDate,
    slackDays: r.after.slackDays,
  }));
  const worsened = simulated.filter((s) => SEVERITY[s.after.status] > SEVERITY[s.before.status]);

  const hypotheticalDate = current === null ? null : addDays(current, delay);
  const result: SimulationResult = {
    simulation: 'NOT_SAVED',
    issueKey: host.issueKey,
    delayDays: delay,
    currentDeliveryDate: current,
    hypotheticalDeliveryDate: hypotheticalDate,
    affectedCommitmentIds: ranked.map((r) => r.id),
    commitments: ranked,
    worsenedCount: worsened.length,
    explanation: explain(host.issueKey, delay, current, simulated, worsened.length),
  };
  if (!editor) return ok(result);
  const beforeMinor = exposureOf(
    pairs.map((p) => ({ commitment: p.commitment, status: p.before })),
  );
  const afterMinor = exposureOf(pairs.map((p) => ({ commitment: p.commitment, status: p.after })));
  return ok({
    ...result,
    exposure: { beforeMinor, afterMinor, changeMinor: afterMinor - beforeMinor },
  });
}

function explain(
  key: string,
  delay: number,
  current: DateOnly | null,
  rows: readonly SimulatedCommitment[],
  worsened: number,
): string {
  if (rows.length === 0) return `No open customer commitment depends on ${key}.`;
  if (delay === 0)
    return `With no delay nothing changes for the ${String(rows.length)} commitment(s) on ${key}.`;
  if (current === null) {
    return `${key} carries no delivery dates, so a delay of ${String(delay)} day(s) cannot move any forecast.`;
  }
  const names = rows
    .filter((r) => r.statusChanged)
    .map((r) => `${r.customerName} (${r.after.status.replace('_', ' ').toLowerCase()})`);
  return worsened === 0
    ? `A ${String(delay)}-day delay of ${key} would not worsen any of the ${String(rows.length)} commitment(s) that depend on it.`
    : `A ${String(delay)}-day delay of ${key} would worsen ${String(worsened)} of ${String(rows.length)} commitment(s): ${names.join(', ')}.`;
}
