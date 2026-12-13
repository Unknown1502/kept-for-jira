/**
 * Presentation helpers for the ledger UI. Pure functions only: nothing here decides a status,
 * computes a forecast or checks a permission — the server does all of that. These functions only
 * turn server values into labels, and raw form text into a request payload.
 */

export type LozengeAppearance = 'success' | 'inprogress' | 'moved' | 'removed' | 'default' | 'new';

interface StatusStyle {
  readonly label: string;
  readonly appearance: LozengeAppearance;
}

const STATUS: Readonly<Record<string, StatusStyle>> = {
  ON_TRACK: { label: 'On track', appearance: 'success' },
  WATCH: { label: 'Watch', appearance: 'inprogress' },
  AT_RISK: { label: 'At risk', appearance: 'moved' },
  BREACHED: { label: 'Breached', appearance: 'removed' },
  UNPLANNED: { label: 'Unplanned', appearance: 'moved' },
  UNKNOWN: { label: 'Unknown', appearance: 'default' },
  DELIVERED: { label: 'Delivered', appearance: 'new' },
};

/** Unknown values fall back to the neutral "Unknown" style: an unrecognised status is never green. */
export function statusStyle(status: string): StatusStyle {
  return STATUS[status] ?? { label: 'Unknown', appearance: 'default' };
}

const LIFECYCLE: Readonly<Record<string, string>> = {
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  DELIVERED_PENDING_ACCEPTANCE: 'Delivered - awaiting customer',
  FULFILLED: 'Fulfilled',
  WAIVED: 'Waived',
};

export function lifecycleLabel(state: string): string {
  return LIFECYCLE[state] ?? 'Unknown';
}

const AUDIT_LABELS: Readonly<Record<string, string>> = {
  COMMITMENT_CREATED: 'Created',
  COMMITMENT_UPDATED: 'Edited',
  COMMITMENT_RENEGOTIATED: 'Due date renegotiated',
  COMMITMENT_ACTIVATED: 'Activated',
  COMMITMENT_WAIVED: 'Waived',
  DELIVERY_DETECTED: 'Delivery detected in Jira',
  DELIVERY_REVOKED: 'Delivery revoked',
  CUSTOMER_CONFIRMED: 'Customer confirmed',
  ALTERNATIVE_CONFIRMATION: 'Confirmed by alternative evidence',
  GAP_REPORTED: 'Customer reported a gap',
  ACCEPTANCE_REQUESTED: 'Acceptance requested',
  ACCEPTANCE_REQUEST_FAILED: 'Acceptance request failed',
  NOTIFICATION_FAILED: 'Owner notification not delivered',
  LINK_ADDED: 'Work item linked',
  LINK_REMOVED: 'Work item unlinked',
  LINK_ISSUE_DELETED: 'Linked work item deleted',
  RISK_STATUS_CHANGED: 'Status changed',
  IMPORT_COMMITTED: 'Imported',
  SETTINGS_CHANGED: 'Settings changed',
  DEMO_RECORD_REMOVED: 'Demo record removed',
};

export function auditLabel(type: string): string {
  return AUDIT_LABELS[type] ?? type;
}

type JsonRecord = Readonly<Record<string, unknown>>;

function parseRecord(json: string | null | undefined): JsonRecord | null {
  if (json === null || json === undefined) return null;
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as JsonRecord)
      : null;
  } catch {
    return null;
  }
}

/**
 * One-line, human description of a history entry's payload (editors only; for everyone else the
 * server sends no payload and this returns `null`). Dates are shown exactly as stored so the
 * original and the revised promise are both visible after a renegotiation.
 */
export function describeAuditChange(
  type: string,
  beforeJson: string | null | undefined,
  afterJson: string | null | undefined,
): string | null {
  const before = parseRecord(beforeJson);
  const after = parseRecord(afterJson);
  if (type === 'COMMITMENT_RENEGOTIATED' && before !== null && after !== null) {
    const from = typeof before['dueDate'] === 'string' ? before['dueDate'] : '?';
    const to = typeof after['dueDate'] === 'string' ? after['dueDate'] : '?';
    const reason = typeof after['reason'] === 'string' ? ` Reason: ${after['reason']}` : '';
    return `Due date ${from} -> ${to}.${reason}`;
  }
  if (type === 'COMMITMENT_WAIVED' && after !== null && typeof after['reason'] === 'string') {
    return `Reason: ${after['reason']}`;
  }
  if (type === 'RISK_STATUS_CHANGED' && before !== null && after !== null) {
    return `${statusStyle(String(before['status'])).label} -> ${statusStyle(String(after['status'])).label}`;
  }
  if (type === 'COMMITMENT_UPDATED' && after !== null) {
    const fields = Object.keys(after).filter((k) => k !== 'reason');
    return fields.length === 0 ? null : `Changed: ${fields.join(', ')}`;
  }
  return null;
}

// -------------------------------------------------------------------------------------------
// Money
// -------------------------------------------------------------------------------------------

function fractionDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Formats integer minor units for display. Only ever called with a value the server sent. */
export function formatMoney(minorUnits: number, currency: string): string {
  const digits = fractionDigits(currency);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(
      minorUnits / 10 ** digits,
    );
  } catch {
    return String(minorUnits);
  }
}

/**
 * A recorded ARR for display. Missing ARR is never shown as zero: seeded data says it was not in
 * the source, anything else says it was not set.
 */
export function formatArr(
  minorUnits: number | null,
  currency: string,
  isSynthetic: boolean,
): string {
  if (minorUnits === null) return isSynthetic ? 'Not in source' : 'Not set';
  return formatMoney(minorUnits, currency);
}

export type MoneyParse =
  | { readonly ok: true; readonly minorUnits: number }
  | { readonly ok: false; readonly message: string };

/**
 * Turns what a person typed ("245,000.50") into integer minor units without ever using
 * floating-point arithmetic. The server validates again; this only gives early feedback.
 */
export function parseMoneyInput(text: string, currency: string): MoneyParse {
  const digits = fractionDigits(currency);
  const cleaned = text.trim().replace(/,/g, '');
  if (cleaned === '') return { ok: false, message: 'Enter an amount.' };
  const match = /^(\d{1,15})(?:\.(\d*))?$/.exec(cleaned);
  if (match === null) return { ok: false, message: 'Use digits only, for example 245000.00.' };
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? '';
  if (fraction.length > digits) {
    return { ok: false, message: `Use at most ${String(digits)} decimal places.` };
  }
  const minor = Number(`${whole}${fraction.padEnd(digits, '0')}`);
  return Number.isSafeInteger(minor)
    ? { ok: true, minorUnits: minor }
    : { ok: false, message: 'That amount is too large.' };
}

/** Minor units -> the text shown in an edit box. */
export function minorUnitsToInput(minorUnits: number, currency: string): string {
  const digits = fractionDigits(currency);
  const s = String(minorUnits).padStart(digits + 1, '0');
  return digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

// -------------------------------------------------------------------------------------------
// Forms
// -------------------------------------------------------------------------------------------

export interface CommitmentFormState {
  readonly customerName: string;
  readonly title: string;
  readonly description: string;
  readonly dueDate: string;
  readonly graceDays: string;
  readonly arr: string;
  readonly consequence: string;
  readonly ownerAccountId: string;
  readonly sourceRef: string;
}

export const EMPTY_FORM: CommitmentFormState = {
  customerName: '',
  title: '',
  description: '',
  dueDate: '',
  graceDays: '0',
  arr: '',
  consequence: '',
  ownerAccountId: '',
  sourceRef: '',
};

export type FieldErrors = Readonly<Record<string, string>>;

const blankToNull = (s: string): string | null => (s.trim() === '' ? null : s.trim());

/**
 * Builds the request body. Only shape problems that make the text un-sendable (ARR not a number,
 * grace days not an integer) are caught here; every business rule is enforced by the server and
 * its message is shown next to the field.
 */
export function buildCommitmentPayload(
  form: CommitmentFormState,
  currency: string,
):
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | { readonly ok: false; readonly errors: FieldErrors } {
  const errors: Record<string, string> = {};
  // A blank ARR is "not recorded" (null), never zero.
  const arr = form.arr.trim() === '' ? null : parseMoneyInput(form.arr, currency);
  if (arr !== null && !arr.ok) errors['arr'] = arr.message;
  const grace = form.graceDays.trim() === '' ? 0 : Number(form.graceDays);
  if (!Number.isInteger(grace) || grace < 0)
    errors['graceDays'] = 'Use a whole number of days, 0 or more.';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      customerName: form.customerName.trim(),
      title: form.title.trim(),
      description: blankToNull(form.description),
      dueDate: form.dueDate.trim(),
      graceDays: grace,
      arr: arr?.ok === true ? arr.minorUnits : null,
      consequence: blankToNull(form.consequence),
      ownerAccountId: form.ownerAccountId.trim(),
      sourceRef: blankToNull(form.sourceRef),
    },
  };
}

/** The fields an edit may change, as a patch containing only what differs from the stored values. */
export function diffPatch(
  original: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    if (original[key] !== value) patch[key] = value;
  }
  return patch;
}

export function errorMessage(error: { code: string; message: string }): string {
  switch (error.code) {
    case 'FORBIDDEN':
      return 'You do not have permission to do that.';
    case 'CONFLICT':
      return 'This commitment was changed by someone else. Reload and try again.';
    case 'NOT_FOUND':
      return 'That commitment no longer exists.';
    case 'INTERNAL':
      return 'Something went wrong. Please try again.';
    default:
      return error.message;
  }
}

// ---------------------------------------------------------------------------------------------
// Settings > Demo environment (admins only; the server decides everything shown here)
// ---------------------------------------------------------------------------------------------

export interface DemoStatusShape {
  readonly state: 'NOT_LOADED' | 'LOADED' | 'PARTIAL' | 'BLOCKED';
  readonly present: readonly string[];
  readonly missing: readonly string[];
  readonly blockedBy: readonly string[];
  readonly demoClock: {
    readonly active: boolean;
    readonly date: string | null;
    readonly dateLabel: string | null;
  };
  readonly readiness: {
    readonly jira: 'CONFIGURED' | 'MISSING' | 'UNAVAILABLE';
    readonly missingIssues: readonly string[];
    readonly propertySyncPending: readonly string[];
  };
  readonly lastOperation: {
    readonly kind: 'LOAD' | 'RESET';
    readonly atLabel: string;
    readonly outcome: string;
    readonly summary: string;
  } | null;
}

const DEMO_TOTAL = 5;

export function demoStatusText(s: DemoStatusShape): string {
  switch (s.state) {
    case 'NOT_LOADED':
      return 'Not loaded';
    case 'LOADED':
      return `Demo data loaded (${String(s.present.length)} of ${String(DEMO_TOTAL)} synthetic commitments)`;
    case 'PARTIAL':
      return `Demo setup incomplete (${String(s.present.length)} of ${String(DEMO_TOTAL)} synthetic commitments; missing ${s.missing.join(', ')})`;
    case 'BLOCKED':
      return `Blocked: ${s.blockedBy.join(', ')} already belong to records the demo seeder did not create`;
  }
}

export function jiraReadinessText(r: DemoStatusShape['readiness']): string {
  if (r.jira === 'CONFIGURED') return 'Jira artifacts configured (PLAT-12, PLAT-20, PLAT-31 found)';
  if (r.jira === 'MISSING') return `Jira artifacts missing: ${r.missingIssues.join(', ')}`;
  return 'Jira artifacts not checked: Jira did not respond';
}

export function demoClockText(c: DemoStatusShape['demoClock']): string {
  return c.active && c.dateLabel !== null ? `Active: ${c.dateLabel}` : 'Inactive';
}

/** Success only when every check passed; anything partial is a warning, never green. */
export function demoOutcomeAppearance(outcome: string): 'success' | 'warning' {
  return outcome === 'LOADED' ||
    outcome === 'ALREADY_LOADED' ||
    outcome === 'RESET' ||
    outcome === 'NOTHING_TO_RESET'
    ? 'success'
    : 'warning';
}

export function demoErrorText(error: { code: string; message: string }): string {
  return error.code === 'FORBIDDEN'
    ? 'Only Jira administrators can load or reset demo data.'
    : error.code === 'INTERNAL'
      ? 'Something went wrong. Please try again.'
      : error.message;
}
