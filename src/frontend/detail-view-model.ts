/**
 * Pure view logic for the commitment detail page. Nothing here decides a status, a slack or a
 * forecast: those come from the server's read model (`evaluateCommitment` -> presentation layer).
 * This only chooses which pieces to show, in which order, and with which words and glyphs, so the
 * components stay free of conditions that could drift from the rules.
 */
import type {
  CommitmentViewModel,
  TimelineEntry,
} from '../application/presentation/commitment-view';
import type { Tone } from '../application/presentation/format';
import type { AcceptanceLabel } from '../application/presentation/status';

export const FORECAST_DISCLAIMER =
  'A forecast is an estimate from Jira dates, not a delivery guarantee.';
export const ENGINE_NOTE = 'Deterministic engine · no language model';
export const TIMELINE_NOTE = 'Oldest first · every change names its actor and source';
export const EVIDENCE_NOTE = "Jira status in Jira's own words";
export const FULFILMENT_NOTE =
  'Fulfilled only after the customer confirms in the JSM portal. Jira Done is not enough.';
export const SAME_WORK_INTRO =
  'These promises depend on the same Jira work. One plan change moves all of them, and only some may cross their date.';
export const SAME_WORK_NONE = 'No other open promise depends on this Jira work.';

export interface AllowedActions {
  readonly activate: boolean;
  readonly edit: boolean;
  readonly renegotiate: boolean;
  readonly waive: boolean;
  readonly reevaluate: boolean;
}

/**
 * What a Commitment editor can do from the page. The server still checks every call; this only
 * hides buttons that could not work. Viewers get nothing.
 */
export function allowedActions(
  state: CommitmentViewModel['lifecycleState'],
  canAct: boolean,
  hasEditableShape: boolean,
): AllowedActions {
  const open = state === 'ACTIVE' || state === 'DELIVERED_PENDING_ACCEPTANCE';
  const closed = state === 'FULFILLED' || state === 'WAIVED';
  return {
    activate: canAct && state === 'DRAFT',
    edit: canAct && hasEditableShape && !closed,
    renegotiate: canAct && open,
    waive: canAct && (state === 'DRAFT' || open),
    reevaluate: canAct && open,
  };
}

export interface MetricCell {
  readonly key: 'slack' | 'arr' | 'consequence' | 'lead';
  readonly label: string;
  /** Large numerals for slack, ARR and lead time; plain semibold text for the consequence. */
  readonly style: 'figure' | 'text';
  readonly figure: string;
  readonly tone: Tone;
  readonly note: string | null;
}

/**
 * The four key facts: slack, ARR, business consequence, warning lead time. ARR is present only
 * for a Commitment editor; a viewer's response carries no amount, and no cell is built for it.
 * A value that is missing says why, and is never shown as zero.
 */
export function metricCells(v: CommitmentViewModel): MetricCell[] {
  const m = v.metrics;
  const cells: MetricCell[] = [
    {
      key: 'slack',
      label: m.slackLabel,
      style: 'figure',
      figure: m.slack === null ? 'Not available' : m.slack.figure,
      tone: m.slack === null ? 'subtle' : m.slack.tone,
      note: m.slack === null ? v.status.riskNote : m.slack.words,
    },
  ];
  if (v.canEdit) {
    cells.push({
      key: 'arr',
      label: 'ARR',
      style: 'figure',
      figure: m.arr.text,
      tone: m.arr.kind === 'value' ? 'neutral' : 'subtle',
      note: m.arrNote,
    });
  }
  cells.push(
    {
      key: 'consequence',
      label: 'Business consequence',
      style: 'text',
      figure: m.consequence,
      tone: m.consequence === 'Not in source' || m.consequence === 'Not set' ? 'subtle' : 'neutral',
      note: null,
    },
    {
      key: 'lead',
      label: 'Warning lead time',
      style: 'figure',
      figure: m.leadTime === null ? 'None yet' : m.leadTime.figure,
      tone: m.leadTime === null ? 'subtle' : 'neutral',
      note:
        m.leadTime === null
          ? 'No At risk warning has been raised for this promise.'
          : m.leadTime.note,
    },
  );
  return cells;
}

/** Customer acceptance is plain text with a glyph, like the lifecycle; never a lozenge. */
export const ACCEPTANCE_GLYPH: Readonly<
  Record<AcceptanceLabel, 'radio' | 'recent' | 'check-circle' | 'warning'>
> = {
  'Not requested': 'radio',
  'Awaiting response': 'recent',
  Accepted: 'check-circle',
  'Gap reported': 'warning',
};

export type TrackerStatus = 'unvisited' | 'current' | 'visited';

export interface TrackerItem {
  readonly id: string;
  readonly label: string;
  readonly percentageComplete: number;
  readonly status: TrackerStatus;
}

type Tracker = CommitmentViewModel['lifecycleTracker'];

/**
 * Fulfilled is where the lifecycle ends, so when it is the current stage nothing is left to do:
 * it counts as complete, not as a step half way through.
 */
export function stageIsComplete(tracker: Tracker, index: number): boolean {
  const stage = tracker.stages[index];
  if (stage === undefined) return false;
  return (
    stage.state === 'done' || (stage.state === 'current' && index === tracker.stages.length - 1)
  );
}

/** Draft, Active, Delivered pending acceptance, Fulfilled. Waived is a label, not a step. */
export function trackerItems(tracker: Tracker): TrackerItem[] {
  return tracker.stages.map((s, i) => ({
    id: `stage-${String(i)}`,
    label: s.label,
    percentageComplete: stageIsComplete(tracker, i) ? 100 : s.state === 'current' ? 50 : 0,
    status: s.state === 'done' ? 'visited' : s.state === 'current' ? 'current' : 'unvisited',
  }));
}

export type TimelineGlyph =
  | 'add-circle'
  | 'clock'
  | 'link'
  | 'unlink'
  | 'check-circle'
  | 'calendar'
  | 'refresh'
  | 'warning'
  | 'person'
  | 'edit'
  | 'send'
  | 'cross-circle'
  | 'info';

/** One glyph per kind of event, chosen from the title the server wrote (a closed, tested list). */
export function timelineGlyph(e: Pick<TimelineEntry, 'title' | 'actorType'>): TimelineGlyph {
  const t = e.title;
  if (t.startsWith('Created') || t.startsWith('Imported')) return 'add-circle';
  if (t === 'Activated') return 'clock';
  if (t.startsWith('Linked')) return 'link';
  if (t.startsWith('Unlinked')) return 'unlink';
  if (t.startsWith('Evaluated')) return 'check-circle';
  if (t.startsWith('Jira:')) return 'calendar';
  if (t.startsWith('Forecast recalculated')) return 'refresh';
  if (t === 'Risk changed') return 'warning';
  if (t.startsWith('Owner notified')) return 'person';
  if (t.startsWith('Owner notification not delivered')) return 'cross-circle';
  if (t.startsWith('Acceptance requested')) return 'send';
  if (t === 'Renegotiated' || t === 'Edited') return 'edit';
  if (t === 'Waived') return 'cross-circle';
  if (e.actorType === 'customer') return 'person';
  return 'info';
}

export interface ChangeLine {
  readonly before: string;
  readonly after: string;
}

export function changeLine(e: Pick<TimelineEntry, 'before' | 'after'>): ChangeLine | null {
  if (e.before === null && e.after === null) return null;
  return { before: e.before ?? '—', after: e.after ?? '—' };
}

/** "Actor · date" under a timeline title, e.g. "Kept engine · Dec 16, 2026". */
export function actorLine(e: Pick<TimelineEntry, 'actor' | 'when' | 'actorIsAccount'>): string {
  return e.actorIsAccount ? e.when : `${e.actor} · ${e.when}`;
}

/**
 * The line under an audit-trail title in the Proof Inspector. A person is returned as an account id
 * for the display-name component to resolve; the text never carries the raw id.
 */
export function auditMeta(
  e: Pick<TimelineEntry, 'actor' | 'actorIsAccount' | 'when' | 'provenance'>,
): { readonly accountId: string | null; readonly text: string } {
  return e.actorIsAccount
    ? { accountId: e.actor, text: `${e.when} · ${e.provenance}` }
    : { accountId: null, text: `${e.when} · ${e.actor} · ${e.provenance}` };
}

/**
 * Request key of a card that fetches its own data. It changes with the commitment and with every
 * reload of the view that hosts the card, so a re-evaluation or an edit is never shown stale.
 */
export function cardKey(id: string, revision: number): string {
  return `${id}:${String(revision)}`;
}

export interface WhyRow {
  readonly label: string;
  readonly text: string;
}

/** Method, Source, Evaluated and Not used, in the design's order; empty rows are left out. */
export function whyRows(why: NonNullable<CommitmentViewModel['why']>): WhyRow[] {
  const rows: WhyRow[] = [
    { label: 'Method', text: why.method },
    { label: 'Source', text: why.source },
  ];
  if (why.evaluated.length > 0) rows.push({ label: 'Evaluated', text: why.evaluated });
  if (why.notUsed !== null) rows.push({ label: 'Not used', text: why.notUsed });
  return rows;
}

export interface ContractRow {
  readonly label: string;
  readonly text: string;
  readonly subdued: boolean;
}

/** Contract date and consequence; the grace period only when there is one. Owner is added by the page. */
export function contractRows(c: CommitmentViewModel['contract']): ContractRow[] {
  const rows: ContractRow[] = [
    { label: 'Contract date', text: c.contractDate, subdued: false },
    {
      label: 'Consequence',
      text: c.consequence,
      subdued: c.consequence === 'Not in source' || c.consequence === 'Not set',
    },
  ];
  if (c.graceDays > 0) {
    rows.push({
      label: 'Grace period',
      text: `${String(c.graceDays)} ${c.graceDays === 1 ? 'day' : 'days'}`,
      subdued: false,
    });
  }
  return rows;
}

/** The title line under the page heading. The owner is added beside it as a Jira user. */
export function subtitle(v: Pick<CommitmentViewModel, 'customerName' | 'reference'>): string {
  return `${v.customerName} · ${v.reference}`;
}

/** Jira status words are shown as Jira writes them; a missing one says so and is not recoloured. */
export function jiraStatusText(status: string): { text: string; missing: boolean } {
  const missing = status === 'Not in source' || status === 'Unavailable';
  return { text: status, missing };
}
