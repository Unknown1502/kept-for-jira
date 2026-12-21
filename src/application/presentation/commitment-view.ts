import type { AuditEvent } from '../../domain/audit/audit-event';
import { markerToken } from '../../domain/commitments/acceptance-marker';
import type { LifecycleState } from '../../domain/commitments/commitment.entity';
import { isOpenLifecycleState } from '../../domain/commitments/commitment.entity';
import type {
  AvailableIssueFact,
  DeliveryFacts,
  ForecastDriver,
} from '../../domain/forecast/forecast.types';
import { daysBetween } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { notFound } from '../../domain/shared/domain-error';
import { err, ok } from '../../domain/shared/result';
import type { Result } from '../../domain/shared/result';
import type { Acceptance, Caller, Deps, StoredEvaluation } from '../ports';
import { getDisplaySettings } from '../display-settings';
import { readGapHold } from '../gap-hold';
import { isEditor, loadForecastConfig } from '../support';
import { commitmentReference } from '../views';
import {
  consequenceThreshold,
  deltaSentence,
  fullDelta,
  fullDeltaLabels,
  labelLayouts,
} from './delta';
import type { DeltaGeometry, LabelRows, LabelWidth } from './delta';
import { count, formatDate, slackText } from './format';
import type { SlackText } from './format';
import {
  arrCell,
  dayOf,
  deliveredOn,
  deltaInputOf,
  driversOf,
  firstAtRisk,
  forecastSourceLong,
  loadOne,
} from './portfolio';
import type { ArrCell, Loaded } from './portfolio';
import { lifecycleDisplay, riskDisplay } from './status';
import type { AcceptanceLabel, LifecycleDisplay, RiskDisplay } from './status';

export type ActorType = 'seed' | 'person' | 'customer' | 'jira-event' | 'engine';

export interface TimelineEntry {
  readonly key: string;
  readonly title: string;
  readonly actorType: ActorType;
  /** "Kept engine", "Jira version event", or an account id the UI renders as a user. */
  readonly actor: string;
  readonly actorIsAccount: boolean;
  /** Provenance chip: "Kept engine", "Observed in Jira", "Customer", "Person". */
  readonly provenance: string;
  readonly when: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly explanation: string | null;
}

export interface EvidenceRow {
  readonly issueKey: string;
  readonly role: 'Primary' | 'Supporting';
  /** Jira's own status words, never recoloured. */
  readonly jiraStatus: string;
  /** The work item's own due date: "Jan 31, 2027", "Not set" or "Unavailable". */
  readonly dueDate: string;
  readonly fixVersion: string;
  readonly fixVersionNote: string | null;
}

export interface CommitmentViewModel {
  readonly id: string;
  readonly reference: string;
  readonly title: string;
  readonly customerName: string;
  readonly ownerAccountId: string;
  readonly rowVersion: number;
  readonly canEdit: boolean;
  readonly lifecycleState: LifecycleState;
  readonly isSynthetic: boolean;
  readonly status: {
    readonly risk: RiskDisplay | null;
    readonly riskNote: string | null;
    readonly lifecycle: LifecycleDisplay;
    readonly acceptance: AcceptanceLabel;
    readonly evaluated: string | null;
  };
  readonly sentence: string;
  readonly delta: DeltaGeometry | null;
  readonly deltaLabels: Readonly<Record<LabelWidth, LabelRows>> | null;
  readonly metrics: {
    readonly slack: SlackText | null;
    readonly slackLabel: string;
    readonly arr: ArrCell;
    readonly arrNote: string | null;
    readonly consequence: string;
    readonly leadTime: { readonly figure: string; readonly note: string } | null;
  };
  readonly why: {
    readonly method: string;
    readonly source: string;
    readonly evaluated: string;
    readonly notUsed: string | null;
  } | null;
  readonly nextStep: {
    readonly text: string;
    readonly action: {
      readonly label: string;
      readonly kind:
        | 'open-issue'
        | 'link-work'
        | 'renegotiate'
        | 'activate'
        | 'mark-ready'
        | 'resolve-request'
        | 'retry-request'
        | 'none';
      readonly issueKey: string | null;
    };
  };
  readonly evidence: readonly EvidenceRow[];
  readonly evidenceNote: string | null;
  readonly timeline: readonly TimelineEntry[];
  readonly lifecycleTracker: {
    readonly stages: readonly {
      readonly label: string;
      readonly state: 'done' | 'current' | 'todo';
    }[];
    readonly waived: boolean;
  };
  readonly acceptanceText: string;
  readonly contract: {
    readonly contractDate: string;
    readonly graceDays: number;
    readonly consequence: string;
  };
  readonly related: readonly {
    readonly id: string;
    readonly reference: string;
    readonly customerName: string;
    readonly risk: RiskDisplay | null;
    readonly line: string;
  }[];
}

const SYSTEM_ACTOR = 'system:kept';

function parse(json: string | null | undefined): Record<string, unknown> {
  if (json === null || json === undefined) return {};
  try {
    const v: unknown = JSON.parse(json);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

const STATUS_WORD = (s: unknown): string =>
  riskDisplay(typeof s === 'string' ? s : 'UNKNOWN').label;

const METHOD_TEXT: Readonly<Record<string, string>> = {
  EXPLICIT:
    'Explicit dates: the latest of unreleased fix-version release dates, issue due dates and sprint ends of open child issues.',
  THROUGHPUT:
    'Throughput: completed work per week in the project, simulated to a P50 and P85 date.',
  COMBINED: 'Explicit dates and throughput together: the later of the two.',
  DELIVERED: 'Delivery detected: every primary linked work item is Done.',
  NONE: 'No forecast: there are no dated linked work items to forecast from.',
};

/** The customer-acceptance word for a stored acceptance state. */
export const ACCEPTANCE: Readonly<Record<string, AcceptanceLabel>> = {
  PENDING_REQUEST: 'Not requested',
  REQUEST_FAILED: 'Not requested',
  REQUESTED: 'Awaiting response',
  CONFIRMED: 'Accepted',
  GAP_REPORTED: 'Gap reported',
  /** The gap hold (ADR 0022): the customer said what is missing and Kept waits for redelivery. */
  AWAITING_REDELIVERY: 'Gap reported',
  /**
   * ADR 0023: Kept has no confirmed request in the customer's portal in any of these four, so the
   * honest word is still 'Not requested'. What is going on is said by the next step, for Editors.
   */
  REQUESTING: 'Not requested',
  REQUEST_DISPATCHED: 'Not requested',
  REQUEST_OUTCOME_UNKNOWN: 'Not requested',
  REQUEST_REFUSED: 'Not requested',
};

function unknownText(after: Record<string, unknown>): string {
  const reason = str(after['reason']);
  if (reason === 'LEASE_EXPIRED') {
    return 'The request was being sent and the sender did not report back. Kept looks for it by its marker and sends nothing more by itself.';
  }
  if (reason === 'MULTIPLE_MATCHES') {
    const keys = Array.isArray(after['requestKeys'])
      ? after['requestKeys'].filter((k): k is string => typeof k === 'string').join(', ')
      : '';
    return `More than one request carries the marker${keys === '' ? '' : ` (${keys})`}. An Editor must choose one.`;
  }
  return 'Jira Service Management gave an unclear answer, so the request may or may not exist. Kept looks for it by its marker and sends nothing more by itself.';
}

function reconciledEntry(
  after: Record<string, unknown>,
): Pick<TimelineEntry, 'title' | 'before' | 'after' | 'explanation'> {
  const reason = str(after['reason']);
  const key = str(after['requestKey']);
  switch (after['action']) {
    case 'LINK':
      return {
        title: 'Request linked by an Editor',
        before: 'Outcome unknown',
        after: 'Awaiting response',
        explanation: `${key ?? 'The request'}: ${reason ?? 'no reason recorded'}`,
      };
    case 'RAISE_NEW':
      return {
        title: 'New request authorised by an Editor',
        before: 'Outcome unknown',
        after: 'Not requested',
        explanation: `The Editor accepted the risk of a duplicate: ${reason ?? 'no reason recorded'}`,
      };
    case 'RETRY':
      return {
        title: 'Refused request retried by an Editor',
        before: 'Refused',
        after: 'Not requested',
        explanation: reason ?? 'no reason recorded',
      };
    case 'LATE_RESULT':
      return {
        title: 'A late result was recorded, not linked',
        before: null,
        after: null,
        explanation: `${key ?? 'A request'} was created by an earlier attempt. It was not linked because the promise had moved on.`,
      };
    default:
      return {
        title: 'Acceptance request reconciled',
        before: null,
        after: null,
        explanation: null,
      };
  }
}

/** The next step while the request is being raised, unknown or refused (ADR 0023); null otherwise. */
async function requestStep(
  deps: Deps,
  row: Acceptance,
  customerName: string,
  canAct: boolean,
): Promise<CommitmentViewModel['nextStep'] | null> {
  const none = { label: '', kind: 'none', issueKey: null } as const;
  switch (row.state) {
    case 'REQUESTING':
    case 'REQUEST_DISPATCHED':
      return {
        text: `Kept is raising the acceptance request in the ${customerName} JSM portal.`,
        action: none,
      };
    case 'REQUEST_OUTCOME_UNKNOWN': {
      // The marker is printed in the request title, so an Editor can search the service desk for it.
      let search = '';
      if (canAct) {
        const claim = await deps.acceptances.readClaim(row.id).catch(() => null);
        if (claim?.requestMarker !== null && claim?.requestMarker !== undefined) {
          search = ` Search the service desk for ${markerToken(claim.requestMarker, row.deliveryCycle)}.`;
        }
      }
      return {
        text: `Kept could not confirm whether the acceptance request for ${customerName} was created, and it sends nothing more by itself.${canAct ? `${search} If it exists, link it. If it does not exist, raise a new one.` : ' An Editor needs to check it.'}`,
        action: canAct
          ? { label: 'Resolve the request', kind: 'resolve-request', issueKey: null }
          : none,
      };
    }
    case 'REQUEST_REFUSED':
      return {
        text: `Jira Service Management refused the acceptance request${row.lastErrorCode === null ? '' : ` (${row.lastErrorCode})`}. Nothing was created and Kept does not send it again by itself.${canAct ? ' Check the service desk setup, then retry.' : ' An Editor needs to retry it.'}`,
        action: canAct
          ? { label: 'Retry the request', kind: 'retry-request', issueKey: null }
          : none,
      };
    default:
      return null;
  }
}

/** Builds the timeline: persisted audit events plus the forecast changes stored with the evaluations. */
export function buildTimeline(
  events: readonly AuditEvent[],
  history: readonly StoredEvaluation[],
  tz: string,
  margin: number,
  dueDate: DateOnly,
  today: DateOnly,
): TimelineEntry[] {
  type Ranked = TimelineEntry & { at: string; rank: number };
  const out: Ranked[] = [];
  const when = (at: string): string => formatDate(dayOf(at as AuditEvent['at'], tz));
  const jira = 'Observed in Jira';

  for (const e of events) {
    const after = parse(e.afterJson);
    const before = parse(e.beforeJson);
    const engine = e.actor === SYSTEM_ACTOR;
    const base = {
      key: e.id,
      at: e.at,
      when: when(e.at),
      actor: engine ? 'Kept engine' : e.actor,
      actorIsAccount: !engine,
      actorType: (engine ? 'engine' : 'person') as ActorType,
      provenance: engine ? 'Kept engine' : 'Person',
      before: null as string | null,
      after: null as string | null,
      explanation: null as string | null,
    };
    switch (e.type) {
      case 'COMMITMENT_CREATED':
        out.push({
          ...base,
          rank: 0,
          title: 'Created',
        });
        break;
      case 'IMPORT_COMMITTED':
        out.push({ ...base, rank: 0, title: 'Imported from CSV as a Draft' });
        break;
      case 'DISCOVERY_APPROVED':
        out.push({
          ...base,
          rank: 0,
          title: `Approved from discovered Jira issue ${str(after['issueKey']) ?? ''}`.trim(),
        });
        break;
      case 'COMMITMENT_ACTIVATED':
        out.push({ ...base, rank: 1, title: 'Activated', before: 'Draft', after: 'Active' });
        break;
      case 'LINK_ADDED':
        out.push({
          ...base,
          rank: 2,
          title: `Linked to ${str(after['issueKey']) ?? 'Jira work'} (${after['role'] === 'SUPPORTING' ? 'supporting' : 'primary'})`,
        });
        break;
      case 'LINK_REMOVED':
        out.push({ ...base, rank: 2, title: `Unlinked ${str(before['issueKey']) ?? 'Jira work'}` });
        break;
      case 'RISK_STATUS_CHANGED': {
        const first =
          before['status'] === 'UNKNOWN' &&
          events.indexOf(e) === events.findIndex((x) => x.type === 'RISK_STATUS_CHANGED');
        const slack =
          typeof after['forecastDate'] === 'string'
            ? daysBetween(after['forecastDate'] as DateOnly, dueDate)
            : null;
        const figure =
          after['status'] === 'BREACHED' ||
          after['status'] === 'UNPLANNED' ||
          after['status'] === 'UNKNOWN' ||
          slack === null
            ? ''
            : `, ${slackText({ status: after['status'] as 'ON_TRACK', slackDays: slack, dueDate, today, riskMarginDays: margin }).figure}`;
        out.push({
          ...base,
          rank: 6,
          title: first ? `Evaluated: ${STATUS_WORD(after['status'])}${figure}` : 'Risk changed',
          before: first ? null : STATUS_WORD(before['status']),
          after: first ? null : STATUS_WORD(after['status']),
          explanation: 'The deterministic engine compared the forecast with the contract date.',
        });
        break;
      }
      case 'OWNER_NOTIFIED':
        out.push({
          ...base,
          rank: 7,
          title: 'Owner notified',
          explanation: `A Jira comment mentioned the owner${str(after['issueKey']) === null ? '' : ` on ${String(after['issueKey'])}`}.`,
        });
        break;
      case 'NOTIFICATION_FAILED':
        out.push({
          ...base,
          rank: 7,
          title: 'Owner notification not delivered',
          explanation: `Reason: ${str(after['reason']) ?? 'delivery error'}. Kept retries it.`,
        });
        break;
      case 'DELIVERY_DETECTED':
        out.push({
          ...base,
          rank: 8,
          title: 'Delivery detected',
          before: 'Active',
          after: 'Delivered, pending acceptance',
          explanation:
            'Every primary linked work item is Done. Jira Done alone does not fulfil the promise.',
        });
        break;
      case 'DELIVERY_REVOKED':
        out.push({
          ...base,
          rank: 8,
          title: 'Delivery withdrawn',
          before: 'Delivered, pending acceptance',
          after: 'Active',
        });
        break;
      case 'ACCEPTANCE_REQUESTED':
        out.push({
          ...base,
          rank: 9,
          title: 'Acceptance requested in Jira Service Management',
          before: 'Not requested',
          after: 'Awaiting response',
          explanation:
            after['method'] === 'ADOPTED_BY_LOOKUP'
              ? 'Found by its marker after an unclear result. No second request was created.'
              : after['method'] === 'LINKED_BY_EDITOR'
                ? 'Linked by an Editor after checking the service desk.'
                : null,
        });
        break;
      case 'ACCEPTANCE_REQUEST_FAILED':
        out.push({
          ...base,
          rank: 9,
          title: 'Acceptance request not created',
          // Before the send nothing could exist, so Kept retries; after it, only an Editor may retry.
          explanation:
            after['phase'] === 'POST_DISPATCH'
              ? 'Jira Service Management refused it. Kept does not send it again by itself: an Editor retries.'
              : 'Setup was incomplete, so nothing was sent. Kept retries once setup is finished.',
        });
        break;
      case 'ACCEPTANCE_OUTCOME_UNKNOWN':
        out.push({
          ...base,
          rank: 9,
          title: 'Acceptance request outcome unknown',
          before: 'Not requested',
          after: 'Outcome unknown',
          explanation: unknownText(after),
        });
        break;
      case 'ACCEPTANCE_RECONCILED':
        out.push({ ...base, rank: 9, ...reconciledEntry(after) });
        break;
      case 'CUSTOMER_CONFIRMED':
        out.push({
          ...base,
          rank: 10,
          actor: 'Customer contact',
          actorIsAccount: false,
          actorType: 'customer',
          provenance: 'Customer',
          title: 'Customer confirmed delivery',
          before: 'Awaiting response',
          after: 'Accepted',
        });
        out.push({
          ...base,
          key: `${e.id}:lifecycle`,
          rank: 11,
          title: 'Lifecycle changed',
          actor: 'Kept engine',
          actorIsAccount: false,
          actorType: 'engine',
          provenance: 'Kept engine',
          before: 'Delivered, pending acceptance',
          after: 'Fulfilled',
        });
        break;
      case 'GAP_REPORTED':
        out.push({
          ...base,
          rank: 10,
          actor: 'Customer contact',
          actorIsAccount: false,
          actorType: 'customer',
          provenance: 'Customer',
          title: 'Customer reported a gap',
          before: 'Awaiting response',
          after: 'Gap reported',
          explanation:
            'The promise is Active again in a new delivery cycle. The first delivery stays in the history.',
        });
        break;
      case 'GAP_HOLD_RELEASED':
        out.push({
          ...base,
          rank: 7,
          title: 'Ready for acceptance again',
          before: 'Gap reported',
          after: 'Ready to ask the customer',
          explanation:
            after['method'] === 'EDITOR'
              ? `An Editor marked it ready: ${str(after['reason']) ?? 'no reason recorded'}`
              : 'Jira shows the linked work completed again after the gap report.',
        });
        break;
      case 'COMMITMENT_RENEGOTIATED':
        out.push({
          ...base,
          rank: 3,
          title: 'Renegotiated',
          before:
            str(before['dueDate']) === null ? null : formatDate(before['dueDate'] as DateOnly),
          after: str(after['dueDate']) === null ? null : formatDate(after['dueDate'] as DateOnly),
          explanation: str(after['reason']) ?? str(before['reason']),
        });
        break;
      case 'COMMITMENT_WAIVED':
        out.push({
          ...base,
          rank: 3,
          title: 'Waived',
          before: 'Active',
          after: 'Waived',
          explanation: str(after['reason']),
        });
        break;
      case 'COMMITMENT_UPDATED':
        out.push({ ...base, rank: 3, title: 'Edited' });
        break;
      case 'SETTINGS_CHANGED':
      case 'LINK_ISSUE_DELETED':
      case 'ALTERNATIVE_CONFIRMATION':
        out.push({
          ...base,
          rank: 3,
          title: e.type === 'LINK_ISSUE_DELETED' ? 'Linked work item deleted in Jira' : 'Recorded',
        });
        break;
    }
  }

  // Forecast changes come from the stored evaluations (oldest -> newest).
  const chronological = [...history].reverse();
  for (let i = 1; i < chronological.length; i += 1) {
    const prev = chronological[i - 1];
    const cur = chronological[i];
    if (prev === undefined || cur === undefined) continue;
    if (
      prev.forecastDate === null ||
      cur.forecastDate === null ||
      prev.forecastDate === cur.forecastDate
    )
      continue;
    const pd = driversOf(prev)[0];
    const cd = driversOf(cur)[0];
    if (
      pd?.kind === 'FIX_VERSION_RELEASE' &&
      cd?.kind === 'FIX_VERSION_RELEASE' &&
      pd.label === cd.label
    ) {
      out.push({
        key: `${cur.id}:jira`,
        at: cur.computedAt,
        rank: 4,
        when: when(cur.computedAt),
        title: `Jira: version ${cd.label ?? '?'} release date changed`,
        actorType: 'jira-event',
        actor: 'Jira version event',
        actorIsAccount: false,
        provenance: jira,
        before: formatDate(pd.date),
        after: formatDate(cd.date),
        explanation: 'Kept re-read the linked work in Jira after the change.',
      });
    }
    out.push({
      key: `${cur.id}:forecast`,
      at: cur.computedAt,
      rank: 5,
      when: when(cur.computedAt),
      title: 'Forecast recalculated',
      actorType: 'engine',
      actor: 'Kept engine',
      actorIsAccount: false,
      provenance: 'Kept engine',
      before: formatDate(prev.forecastDate),
      after: formatDate(cur.forecastDate),
      explanation: driverExplanation(cd),
    });
  }
  return out
    .sort((a, b) => a.at.localeCompare(b.at) || a.rank - b.rank)
    .map(({ at: _at, rank: _rank, ...entry }) => entry);
}

function driverExplanation(d: ForecastDriver | undefined): string | null {
  if (d === undefined) return null;
  switch (d.kind) {
    case 'FIX_VERSION_RELEASE':
      return `The latest date now comes from version ${d.label ?? '?'} on ${d.issueKey}.`;
    case 'ISSUE_DUE_DATE':
      return `The latest date now comes from the due date of ${d.issueKey}.`;
    case 'SPRINT_END':
      return `The latest date now comes from the sprint end of ${d.issueKey}.`;
  }
}

function nextStep(
  l: Loaded,
  primaryKey: string | null,
  margin: number,
): CommitmentViewModel['nextStep'] {
  const c = l.commitment;
  const due = formatDate(c.dueDate);
  if (c.lifecycleState === 'DRAFT')
    return {
      text: 'This promise is a Draft. Activate it to start forecasting.',
      action: { label: 'Activate', kind: 'activate', issueKey: null },
    };
  if (c.lifecycleState === 'WAIVED')
    return { text: 'Waived. Nothing to do.', action: { label: '', kind: 'none', issueKey: null } };
  if (c.lifecycleState === 'FULFILLED')
    return {
      text: 'Nothing to do. The customer confirmed delivery.',
      action: { label: '', kind: 'none', issueKey: null },
    };
  if (c.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE') {
    return {
      text: `Waiting for ${c.customerName} to confirm the delivery in their JSM portal.`,
      action: { label: '', kind: 'none', issueKey: null },
    };
  }
  switch (l.latest?.status ?? 'UNKNOWN') {
    case 'AT_RISK':
      return {
        text: `Ask the team on ${primaryKey ?? 'the linked work'} whether the date can move back to ${due}. If it can't, renegotiate with ${c.customerName} before that date.`,
        action: {
          label: primaryKey === null ? 'Renegotiate date' : `Open ${primaryKey} context`,
          kind: primaryKey === null ? 'renegotiate' : 'open-issue',
          issueKey: primaryKey,
        },
      };
    case 'BREACHED':
      return {
        text: `The contract date passed. Agree a new date with ${c.customerName} and renegotiate, or waive the promise with a reason.`,
        action: { label: 'Renegotiate date', kind: 'renegotiate', issueKey: null },
      };
    case 'UNPLANNED':
      return {
        text: 'No Jira work is linked. Link the work that delivers this promise so Kept can forecast it.',
        action: { label: 'Link Jira work', kind: 'link-work', issueKey: null },
      };
    case 'UNKNOWN':
      if (l.latest?.errorCode === 'INSUFFICIENT_EVIDENCE' && primaryKey !== null) {
        // Kept read the work fine; there is just no date to forecast from.
        return {
          text: `Kept read ${primaryKey} but it has no date to forecast from. Add a Jira due date, or plan it into a fix version that has a release date.`,
          action: { label: `Open ${primaryKey} context`, kind: 'open-issue', issueKey: primaryKey },
        };
      }
      return {
        text: `Kept can't read the linked work${primaryKey === null ? '' : ` (${primaryKey})`}. It may have been deleted, or Kept has no access to its project. Check app access or link other work.`,
        action: { label: 'Link Jira work', kind: 'link-work', issueKey: null },
      };
    case 'WATCH':
      return {
        text: `Slack is under the ${String(margin)}-day margin. Watch ${primaryKey ?? 'the linked work'} for date changes.`,
        action:
          primaryKey === null
            ? { label: '', kind: 'none', issueKey: null }
            : { label: `Open ${primaryKey} context`, kind: 'open-issue', issueKey: primaryKey },
      };
    default:
      return {
        text: 'Nothing to do now. Kept keeps watching the linked work.',
        action: { label: '', kind: 'none', issueKey: null },
      };
  }
}

/** The next step while a customer's gap report holds the promise open (ADR 0022). */
function heldNextStep(
  customerName: string,
  gapOn: string,
  canAct: boolean,
): CommitmentViewModel['nextStep'] {
  return {
    text: `${customerName} reported a gap on ${gapOn}. Kept will not ask for acceptance again until the linked work is delivered again: reopen it and complete it again, or mark it ready once the gap is fixed.`,
    action: canAct
      ? { label: 'Mark ready for re-acceptance', kind: 'mark-ready', issueKey: null }
      : { label: '', kind: 'none', issueKey: null },
  };
}

function tracker(state: LifecycleState): CommitmentViewModel['lifecycleTracker'] {
  const order: LifecycleState[] = ['DRAFT', 'ACTIVE', 'DELIVERED_PENDING_ACCEPTANCE', 'FULFILLED'];
  const at = state === 'WAIVED' ? -1 : order.indexOf(state);
  return {
    waived: state === 'WAIVED',
    stages: order.map((s, i) => ({
      label: lifecycleDisplay(s).label,
      state: at < 0 ? 'todo' : i < at ? 'done' : i === at ? 'current' : 'todo',
    })),
  };
}

async function readEvidence(
  deps: Deps,
  l: Loaded,
): Promise<{ rows: EvidenceRow[]; note: string | null }> {
  if (l.links.length === 0) return { rows: [], note: 'No Jira work is linked.' };
  let facts: DeliveryFacts;
  try {
    facts = await deps.facts.read(l.links);
  } catch {
    facts = {
      outcome: 'UNAVAILABLE',
      fetchedAt: deps.clock.now(),
      reason: 'FETCH_FAILED',
      detail: 'Jira did not respond.',
    };
  }
  const rows = l.links.map((link): EvidenceRow => {
    const fact =
      facts.outcome === 'AVAILABLE'
        ? facts.issues.find((i) => i.issueId === link.issueId)
        : undefined;
    const role = link.role === 'PRIMARY' ? 'Primary' : 'Supporting';
    if (fact?.availability !== 'OK') {
      return {
        issueKey: link.issueKey,
        role,
        jiraStatus: 'Kept cannot read this work item',
        dueDate: 'Unavailable',
        fixVersion: 'Unavailable',
        fixVersionNote: null,
      };
    }
    const f: AvailableIssueFact = fact;
    const v = [...f.fixVersions].sort((a, b) =>
      (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''),
    )[0];
    return {
      issueKey: f.issueKey,
      role,
      jiraStatus: f.statusName ?? (f.isDone ? 'Done' : 'Not in source'),
      dueDate: f.dueDate === null ? 'Not set' : formatDate(f.dueDate),
      fixVersion:
        v === undefined
          ? 'No fix version'
          : `Version ${v.name}${v.releaseDate === null ? '' : ` · ${formatDate(v.releaseDate)}`}`,
      fixVersionNote:
        v === undefined ? null : v.released ? 'Released' : 'Unreleased · release date',
    };
  });
  return {
    rows,
    note:
      facts.outcome === 'UNAVAILABLE'
        ? 'Jira did not respond. These rows show what Kept last knew about the links.'
        : null,
  };
}

/** The commitment detail page. Read-only; every number comes from the stored evaluations. */
export async function getCommitmentView(
  deps: Deps,
  caller: Caller,
  id: string,
): Promise<Result<CommitmentViewModel>> {
  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  const [editor, display, config, l] = await Promise.all([
    isEditor(deps, caller),
    getDisplaySettings(deps),
    loadForecastConfig(deps),
    loadOne(deps, commitment),
  ]);
  const c = commitment;
  const today = deps.clock.today();
  const tz = display.timeZone;
  const status = l.latest?.status ?? 'UNKNOWN';
  const active = c.lifecycleState === 'ACTIVE';
  const delivered = deliveredOn(l);
  const input = deltaInputOf(l, today);
  const threshold = consequenceThreshold(c.consequence, c.dueDate);
  const acceptanceRow = await deps.acceptances.getByCommitmentCycle(c.id, c.deliveryCycle);
  // A customer's gap report holds the promise open until the work is delivered again (ADR 0022).
  const hold = await readGapHold(deps, c);
  const gapOn = hold === null ? null : formatDate(dayOf(hold.gapReportedAt, tz));
  const acceptance: AcceptanceLabel =
    hold !== null
      ? 'Gap reported'
      : acceptanceRow === null
        ? 'Not requested'
        : (ACCEPTANCE[acceptanceRow.state] ?? 'Not requested');
  const recovery =
    acceptanceRow !== null && c.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE'
      ? await requestStep(deps, acceptanceRow, c.customerName, editor)
      : null;
  const fulfilledOn =
    c.lifecycleState === 'FULFILLED' &&
    acceptanceRow?.decidedAt !== null &&
    acceptanceRow?.decidedAt !== undefined
      ? dayOf(acceptanceRow.decidedAt, tz)
      : null;
  const showDelta = c.lifecycleState !== 'DRAFT' && c.lifecycleState !== 'WAIVED';
  const delta = showDelta ? fullDelta(input) : null;
  const evaluatedOn = l.latest === null ? null : formatDate(dayOf(l.latest.computedAt, tz));
  const primaryKey =
    l.links.find((x) => x.role === 'PRIMARY')?.issueKey ?? l.links[0]?.issueKey ?? null;

  let slack: SlackText | null = null;
  if (active)
    slack = slackText({
      status,
      slackDays: l.latest?.slackDays ?? null,
      dueDate: c.dueDate,
      today,
      riskMarginDays: config.riskMarginDays,
      unknownDetail: l.latest?.errorDetail ?? null,
    });
  else if (delivered !== null)
    slack = slackText({
      status: 'DELIVERED',
      slackDays: daysBetween(delivered, c.dueDate),
      dueDate: c.dueDate,
      today,
      riskMarginDays: config.riskMarginDays,
    });

  const firstRisk = active ? firstAtRisk(l.history, tz) : null;
  const arr = arrCell(c, editor, display.currency);

  const [events, evidence, relatedIds] = await Promise.all([
    deps.audit.listByCommitment(c.id, 200),
    readEvidence(deps, l),
    Promise.all(l.links.map((x) => deps.links.commitmentIdsForIssue(x.issueId))),
  ]);
  const others = [...new Set(relatedIds.flat())].filter((x) => x !== c.id);
  const related: CommitmentViewModel['related'][number][] = [];
  for (const otherId of others) {
    const other = await deps.commitments.getById(otherId);
    if (other === null || !isOpenLifecycleState(other.lifecycleState)) continue;
    const ol = await loadOne(deps, other);
    const os = ol.latest?.status ?? 'UNKNOWN';
    const st = slackText({
      status: os,
      slackDays: ol.latest?.slackDays ?? null,
      dueDate: other.dueDate,
      today,
      riskMarginDays: config.riskMarginDays,
    });
    related.push({
      id: other.id,
      reference: commitmentReference(other.id, other.reference),
      customerName: other.customerName,
      risk: other.lifecycleState === 'ACTIVE' ? riskDisplay(os) : null,
      line: `${commitmentReference(other.id, other.reference)} · promised ${formatDate(other.dueDate)} · ${st.figure}`,
    });
  }

  return ok({
    id: c.id,
    reference: commitmentReference(c.id, c.reference),
    title: c.title,
    customerName: c.customerName,
    ownerAccountId: c.ownerAccountId,
    rowVersion: c.rowVersion,
    canEdit: editor,
    lifecycleState: c.lifecycleState,
    isSynthetic: c.isSynthetic,
    status: {
      risk: active ? riskDisplay(status) : null,
      riskNote: active
        ? null
        : c.lifecycleState === 'DRAFT'
          ? 'Not forecast while Draft'
          : `Not forecast while ${lifecycleDisplay(c.lifecycleState).label}`,
      lifecycle: lifecycleDisplay(c.lifecycleState),
      acceptance,
      evaluated: evaluatedOn,
    },
    sentence:
      gapOn !== null
        ? `The customer reported a gap on ${gapOn}. The promise stays open until the linked work is delivered again.`
        : showDelta
          ? deltaSentence({ ...input, fulfilledOn })
          : c.lifecycleState === 'DRAFT'
            ? 'This promise is a Draft and is not evaluated until it is activated.'
            : 'This promise is waived. It has no forecast and is out of risk counts.',
    delta,
    deltaLabels:
      delta === null
        ? null
        : labelLayouts(fullDeltaLabels(input, delta, threshold?.label ?? null, '')),
    metrics: {
      slack,
      slackLabel: delivered !== null && !active ? 'Delivery' : 'Slack',
      arr,
      arrNote:
        arr.kind === 'value' && (status === 'AT_RISK' || status === 'BREACHED') && active
          ? 'Exposed: the promise is at risk'
          : arr.kind === 'not-in-source'
            ? 'The scenario gives no ARR for this commitment'
            : arr.kind === 'restricted'
              ? 'Restricted to Commitment editors'
              : null,
      consequence: c.consequence ?? (c.isSynthetic ? 'Not in source' : 'Not set'),
      leadTime:
        firstRisk === null
          ? null
          : {
              figure: count(Math.max(0, daysBetween(firstRisk, c.dueDate)), 'day'),
              note: `First At risk ${formatDate(firstRisk)}, ${firstRisk <= c.dueDate ? 'before' : 'after'} the contract date`,
            },
    },
    why:
      l.latest === null
        ? null
        : {
            method: METHOD_TEXT[l.latest.method] ?? l.latest.method,
            source: forecastSourceLong(l) ?? l.latest.errorDetail ?? 'No dated source.',
            evaluated: evaluatedOn ?? '',
            notUsed:
              l.latest.method === 'EXPLICIT' || l.latest.method === 'NONE'
                ? 'Throughput forecast (P50/P85). It needs at least 4 weeks of project history, and this build of Kept does not read throughput yet.'
                : null,
          },
    nextStep:
      gapOn !== null
        ? heldNextStep(c.customerName, gapOn, editor)
        : (recovery ?? nextStep(l, primaryKey, config.riskMarginDays)),
    evidence: evidence.rows,
    evidenceNote: evidence.note,
    timeline: buildTimeline(events, l.history, tz, config.riskMarginDays, c.dueDate, today),
    lifecycleTracker: tracker(c.lifecycleState),
    acceptanceText:
      hold !== null && gapOn !== null
        ? `The customer reported a gap on ${gapOn}. Kept does not ask again until the linked work is delivered again, or an Editor marks it ready.${editor && hold.gapNote !== null ? ` What the customer says is missing: “${hold.gapNote}”` : ''}`
        : acceptance === 'Accepted'
          ? `Confirmed by the ${c.customerName} contact${fulfilledOn === null ? '' : ` on ${formatDate(fulfilledOn)}`} in the JSM portal.`
          : acceptance === 'Awaiting response'
            ? `A request is waiting in the ${c.customerName} JSM portal.`
            : acceptance === 'Gap reported'
              ? 'The customer reported a gap. The promise is Active again.'
              : recovery !== null
                ? 'The acceptance request is not confirmed in the customer’s JSM portal yet. See the next step.'
                : 'Kept raises a request in the customer’s JSM portal when every primary linked work item is Done.',
    contract: {
      contractDate: formatDate(c.dueDate),
      graceDays: c.graceDays,
      consequence: c.consequence ?? (c.isSynthetic ? 'Not in source' : 'Not set'),
    },
    related,
  });
}
