import type { LifecycleState } from '../../domain/commitments/commitment.entity';
import type { EvaluationStatus } from '../../domain/forecast/forecast.types';

/**
 * The status language from the identity board: every state pairs a glyph, a word and a colour,
 * so removing the colour still leaves the state readable. Four dimensions stay separate:
 * forecast risk (the only one with a lozenge), lifecycle, customer acceptance and Jira status
 * (shown in Jira's own words, never recoloured).
 */
export type RiskGlyph =
  'check-circle' | 'clock' | 'warning' | 'error' | 'add-circle' | 'question-circle' | 'shortcut';

/** UI Kit lozenge appearances ("new" set); legacy ones only where the platform forces them. */
export type LozengeTone =
  'success' | 'accent-yellow' | 'warning' | 'danger' | 'information' | 'neutral' | 'new';
export type LegacyLozenge = 'success' | 'moved' | 'removed' | 'inprogress' | 'default' | 'new';

export interface RiskDisplay {
  readonly status: EvaluationStatus;
  readonly label: string;
  readonly glyph: RiskGlyph;
  /** ADS token for the glyph and bar (non-text contrast 3:1 or more on white). */
  readonly iconToken: string;
  /** ADS token for text of this tone (4.5:1 or more). */
  readonly textToken: string;
  readonly lozenge: LozengeTone;
  /** For the collapsed Jira issue-panel header, which only takes the older types. */
  readonly legacyLozenge: LegacyLozenge;
  /** Ledger order: lower is more urgent. */
  readonly urgency: number;
}

const RISK: Readonly<Record<EvaluationStatus, RiskDisplay>> = {
  BREACHED: {
    status: 'BREACHED',
    label: 'Breached',
    glyph: 'error',
    iconToken: 'color.icon.danger',
    textToken: 'color.text.danger',
    lozenge: 'danger',
    legacyLozenge: 'removed',
    urgency: 0,
  },
  AT_RISK: {
    status: 'AT_RISK',
    label: 'At risk',
    glyph: 'warning',
    iconToken: 'color.icon.warning',
    textToken: 'color.text.warning',
    lozenge: 'warning',
    legacyLozenge: 'moved',
    urgency: 1,
  },
  UNKNOWN: {
    status: 'UNKNOWN',
    label: 'Unknown',
    glyph: 'question-circle',
    iconToken: 'color.border.bold',
    textToken: 'color.text.subtle',
    lozenge: 'neutral',
    legacyLozenge: 'default',
    urgency: 2,
  },
  UNPLANNED: {
    status: 'UNPLANNED',
    label: 'Unplanned',
    glyph: 'add-circle',
    iconToken: 'color.border.bold',
    textToken: 'color.text.subtle',
    lozenge: 'information',
    legacyLozenge: 'inprogress',
    urgency: 3,
  },
  WATCH: {
    status: 'WATCH',
    label: 'Watch',
    glyph: 'clock',
    iconToken: 'color.icon.accent.yellow',
    textToken: 'color.text',
    lozenge: 'accent-yellow',
    legacyLozenge: 'moved',
    urgency: 4,
  },
  ON_TRACK: {
    status: 'ON_TRACK',
    label: 'On track',
    glyph: 'check-circle',
    iconToken: 'color.icon.success',
    textToken: 'color.text.success',
    lozenge: 'success',
    legacyLozenge: 'success',
    urgency: 5,
  },
  DELIVERED: {
    status: 'DELIVERED',
    label: 'Delivered',
    glyph: 'shortcut',
    iconToken: 'color.icon.success',
    textToken: 'color.text.success',
    lozenge: 'new',
    legacyLozenge: 'new',
    urgency: 6,
  },
};

/** Unrecognised values fall back to Unknown: a state Kept cannot name is never shown as healthy. */
export function riskDisplay(status: string): RiskDisplay {
  // Own keys only: "constructor" or "__proto__" must not resolve to an Object.prototype member.
  return Object.prototype.hasOwnProperty.call(RISK, status)
    ? RISK[status as EvaluationStatus]
    : RISK.UNKNOWN;
}

export interface LifecycleDisplay {
  readonly state: LifecycleState;
  readonly label: string;
  readonly glyph: 'edit' | 'clock' | 'shortcut' | 'check-circle' | 'cross-circle';
  /** After open promises: Delivered, Draft, Fulfilled, Waived (handoff default order). */
  readonly urgency: number;
}

const LIFECYCLE: Readonly<Record<LifecycleState, LifecycleDisplay>> = {
  DRAFT: { state: 'DRAFT', label: 'Draft', glyph: 'edit', urgency: 8 },
  ACTIVE: { state: 'ACTIVE', label: 'Active', glyph: 'clock', urgency: 0 },
  DELIVERED_PENDING_ACCEPTANCE: {
    state: 'DELIVERED_PENDING_ACCEPTANCE',
    label: 'Delivered, pending acceptance',
    glyph: 'shortcut',
    urgency: 7,
  },
  FULFILLED: { state: 'FULFILLED', label: 'Fulfilled', glyph: 'check-circle', urgency: 9 },
  WAIVED: { state: 'WAIVED', label: 'Waived', glyph: 'cross-circle', urgency: 10 },
};

export function lifecycleDisplay(state: LifecycleState): LifecycleDisplay {
  return LIFECYCLE[state];
}

/** The display bucket a commitment belongs to in the ledger (filters, order, counts). */
export type LedgerBucket =
  | 'BREACHED'
  | 'AT_RISK'
  | 'UNKNOWN'
  | 'UNPLANNED'
  | 'WATCH'
  | 'ON_TRACK'
  | 'DELIVERED'
  | 'DRAFT'
  | 'FULFILLED'
  | 'WAIVED';

export const BUCKET_ORDER: readonly LedgerBucket[] = [
  'BREACHED',
  'AT_RISK',
  'UNKNOWN',
  'UNPLANNED',
  'WATCH',
  'ON_TRACK',
  'DELIVERED',
  'DRAFT',
  'FULFILLED',
  'WAIVED',
];

export const BUCKET_LABEL: Readonly<Record<LedgerBucket, string>> = {
  BREACHED: 'Breached',
  AT_RISK: 'At risk',
  UNKNOWN: 'Unknown',
  UNPLANNED: 'Unplanned',
  WATCH: 'Watch',
  ON_TRACK: 'On track',
  DELIVERED: 'Delivered',
  DRAFT: 'Draft',
  FULFILLED: 'Fulfilled',
  WAIVED: 'Waived',
};

/** Forecast risk exists only while Active; the other lifecycle states are their own bucket. */
export function bucketOf(lifecycle: LifecycleState, risk: EvaluationStatus): LedgerBucket {
  switch (lifecycle) {
    case 'DRAFT':
      return 'DRAFT';
    case 'WAIVED':
      return 'WAIVED';
    case 'FULFILLED':
      return 'FULFILLED';
    case 'DELIVERED_PENDING_ACCEPTANCE':
      return 'DELIVERED';
    case 'ACTIVE':
      return risk === 'DELIVERED' ? 'DELIVERED' : risk;
  }
}

export type AcceptanceLabel = 'Not requested' | 'Awaiting response' | 'Accepted' | 'Gap reported';
