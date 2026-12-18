import type { EvaluationStatus } from '../forecast/forecast.types';
import { parseDateOnly } from '../shared/dates';
import type { DateOnly, IsoInstant } from '../shared/dates';
import { validationError } from '../shared/domain-error';
import { parseUuid } from '../shared/ids';
import { parseMinorUnits } from '../shared/money';
import type { MinorUnits } from '../shared/money';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { Commitment, LifecycleState } from './commitment.entity';
import { isOpenLifecycleState } from './commitment.entity';
import { immutableInState, notEvaluable, reasonRequired } from './commitment.errors';

const MAX = {
  title: 255,
  customerName: 255,
  customerOrgId: 64,
  description: 5000,
  consequence: 1000,
  sourceRef: 500,
  reason: 1000,
} as const;

const MIN_DUE_DATE = '2000-01-01';
const MAX_DUE_DATE = '2100-12-31';
const MAX_GRACE_DAYS = 365;
/** Atlassian account ids (`712020:uuid`, hex ids) and `system:` actors. Rejects emails on purpose. */
const ACCOUNT_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;

/**
 * Identity used to group a customer's commitments (exposure, customer views). A JSM organization
 * id wins; otherwise the name is normalised so case, spacing and unicode form do not split one
 * customer into several rows. The `org:` / `name:` prefix prevents a name colliding with an id.
 */
export function customerKey(orgId: string | null, name: string): string {
  if (orgId !== null && orgId.length > 0) return `org:${orgId}`;
  const normalised = name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return `name:${normalised}`;
}

/**
 * Every validator takes `unknown`: values arrive from UI forms, CSV cells and Rovo actions, all of
 * which are untrusted, so the runtime type is checked here rather than assumed from the TS type.
 * Error messages never echo the offending value (it may be ARR or free text).
 */
type Text = string | null | undefined;

function optionalText(field: string, raw: unknown, max: number): Result<string | null> {
  if (raw === null || raw === undefined) return ok(null);
  if (typeof raw !== 'string') return err(validationError(field, `${field} must be text.`));
  const trimmed = raw.trim();
  if (trimmed.length === 0) return ok(null);
  if (trimmed.length > max) return err(validationError(field, `${field} is too long.`));
  return ok(trimmed);
}

function requiredText(field: string, raw: unknown, max: number): Result<string> {
  const value = optionalText(field, raw, max);
  if (!value.ok) return value;
  if (value.value === null) return err(validationError(field, `${field} is required.`));
  return ok(value.value);
}

function accountId(field: string, raw: unknown): Result<string> {
  return typeof raw === 'string' && ACCOUNT_ID_RE.test(raw)
    ? ok(raw)
    : err(validationError(field, `${field} must be an Atlassian account id.`));
}

function dueDate(raw: unknown): Result<DateOnly> {
  const parsed = typeof raw === 'string' ? parseDateOnly(raw) : null;
  if (!parsed?.ok) {
    return err(validationError('dueDate', 'dueDate must be a real YYYY-MM-DD date.'));
  }
  if (parsed.value < MIN_DUE_DATE || parsed.value > MAX_DUE_DATE) {
    return err(validationError('dueDate', 'dueDate is outside the supported range.'));
  }
  return parsed;
}

function graceDays(raw: unknown): Result<number> {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_GRACE_DAYS) {
    return err(validationError('graceDays', 'graceDays must be a whole number from 0 to 365.'));
  }
  return ok(raw);
}

function arr(raw: unknown): Result<MinorUnits | null> {
  // Not recorded is a legitimate state ("Not set"), distinct from a recorded zero.
  if (raw === null || raw === undefined || raw === '') return ok(null);
  const parsed = parseMinorUnits(raw);
  return parsed.ok
    ? parsed
    : err(validationError('arr', 'arr must be a non-negative whole number of minor units.'));
}

export interface CommitmentInput {
  readonly customerOrgId?: Text;
  readonly customerName: string;
  readonly title: string;
  readonly description?: Text;
  readonly dueDate: string;
  readonly graceDays?: number | undefined;
  /** Optional: omitted, `null` or `''` means not recorded. */
  readonly arr?: unknown;
  readonly consequence?: Text;
  readonly ownerAccountId: string;
  readonly sourceRef?: Text;
}

export interface CreateMeta {
  readonly id: string;
  readonly now: IsoInstant;
  readonly actor: string;
  readonly isSynthetic: boolean;
  /** Sequential handle allocated by the application (C-101...). */
  readonly reference?: string | null;
}

/** Validated, normalised commercial fields (everything a user may type). */
type Fields = Pick<
  Commitment,
  | 'customerOrgId'
  | 'customerName'
  | 'title'
  | 'description'
  | 'dueDate'
  | 'graceDays'
  | 'arr'
  | 'consequence'
  | 'ownerAccountId'
  | 'sourceRef'
>;

type FieldName = keyof Fields;

type Validators = { [K in FieldName]: (raw: unknown) => Result<Fields[K]> };

const VALIDATORS: Validators = {
  customerOrgId: (raw) => optionalText('customerOrgId', raw, MAX.customerOrgId),
  customerName: (raw) => requiredText('customerName', raw, MAX.customerName),
  title: (raw) => requiredText('title', raw, MAX.title),
  description: (raw) => optionalText('description', raw, MAX.description),
  dueDate: (raw) => dueDate(raw),
  graceDays: (raw) => graceDays(raw),
  arr: (raw) => arr(raw),
  consequence: (raw) => optionalText('consequence', raw, MAX.consequence),
  ownerAccountId: (raw) => accountId('ownerAccountId', raw),
  sourceRef: (raw) => optionalText('sourceRef', raw, MAX.sourceRef),
};

function validateField<K extends FieldName>(name: K, raw: unknown): Result<Fields[K]> {
  return VALIDATORS[name](raw);
}

export function createDraft(input: CommitmentInput, meta: CreateMeta): Result<Commitment> {
  const id = parseUuid(meta.id);
  if (!id.ok) return id;
  const actor = accountId('actor', meta.actor);
  if (!actor.ok) return actor;

  const customerOrgId = validateField('customerOrgId', input.customerOrgId);
  if (!customerOrgId.ok) return customerOrgId;
  const customerName = validateField('customerName', input.customerName);
  if (!customerName.ok) return customerName;
  const title = validateField('title', input.title);
  if (!title.ok) return title;
  const description = validateField('description', input.description);
  if (!description.ok) return description;
  const due = validateField('dueDate', input.dueDate);
  if (!due.ok) return due;
  const grace = validateField('graceDays', input.graceDays ?? 0);
  if (!grace.ok) return grace;
  const amount = validateField('arr', input.arr);
  if (!amount.ok) return amount;
  const consequence = validateField('consequence', input.consequence);
  if (!consequence.ok) return consequence;
  const owner = validateField('ownerAccountId', input.ownerAccountId);
  if (!owner.ok) return owner;
  const sourceRef = validateField('sourceRef', input.sourceRef);
  if (!sourceRef.ok) return sourceRef;

  const reference = meta.reference ?? null;
  if (reference !== null && !/^C-[1-9]\d{0,6}$/.test(reference)) {
    return err(validationError('reference', 'reference must look like C-101.'));
  }

  return ok({
    id: id.value,
    reference,
    customerOrgId: customerOrgId.value,
    customerName: customerName.value,
    customerKey: customerKey(customerOrgId.value, customerName.value),
    title: title.value,
    description: description.value,
    dueDate: due.value,
    graceDays: grace.value,
    arr: amount.value,
    consequence: consequence.value,
    ownerAccountId: owner.value,
    lifecycleState: 'DRAFT',
    riskStatus: 'UNKNOWN',
    sourceRef: sourceRef.value,
    isSynthetic: meta.isSynthetic,
    deliveryCycle: 1,
    rowVersion: 1,
    activatedAt: null,
    createdAt: meta.now,
    updatedAt: meta.now,
    createdBy: actor.value,
    updatedBy: actor.value,
  });
}

// ---------------------------------------------------------------------------------------------
// Editing and renegotiation
// ---------------------------------------------------------------------------------------------

/** Only these keys are ever read from a patch: lifecycle, risk, version and cycle cannot be set. */
const EDITABLE_FIELDS = [
  'customerOrgId',
  'customerName',
  'title',
  'description',
  'dueDate',
  'graceDays',
  'arr',
  'consequence',
  'ownerAccountId',
  'sourceRef',
] as const satisfies readonly FieldName[];

/** Changing these on an open promise is a renegotiation and needs a recorded reason. */
const COMMERCIAL_FIELDS: ReadonlySet<FieldName> = new Set([
  'dueDate',
  'graceDays',
  'arr',
  'title',
  'customerName',
  'customerOrgId',
]);

/**
 * Whether an edit needs a recorded reason: any commercial field changing on an open commitment is a
 * renegotiation. One rule for the server and for the edit form, so the form can never hide a reason
 * input the server then demands.
 */
export function changeNeedsReason(
  state: LifecycleState,
  changedFields: readonly string[],
): boolean {
  return (
    isOpenLifecycleState(state) && changedFields.some((f) => COMMERCIAL_FIELDS.has(f as FieldName))
  );
}

/** Changing these changes the forecast arithmetic, so the commitment must be re-evaluated. */
const REEVALUATION_FIELDS: ReadonlySet<FieldName> = new Set(['dueDate', 'graceDays']);

export type CommitmentPatch = Partial<Record<FieldName, unknown>>;

export interface EditContext {
  readonly actor: string;
  readonly now: IsoInstant;
  readonly reason?: string | undefined;
}

export type ChangeKind = 'NONE' | 'UPDATED' | 'RENEGOTIATED';

export interface ChangeSummary {
  readonly kind: ChangeKind;
  readonly changedFields: readonly FieldName[];
  /** Values of the changed fields only. May include ARR: audit-only, never logged. */
  readonly before: Readonly<Record<string, string | number | null>>;
  readonly after: Readonly<Record<string, string | number | null>>;
  readonly reason: string | null;
  readonly requiresReevaluation: boolean;
}

export interface EditOutcome {
  readonly commitment: Commitment;
  readonly change: ChangeSummary;
}

const NO_CHANGE: ChangeSummary = {
  kind: 'NONE',
  changedFields: [],
  before: {},
  after: {},
  reason: null,
  requiresReevaluation: false,
};

export function applyEdit(
  current: Commitment,
  patch: CommitmentPatch,
  context: EditContext,
): Result<EditOutcome> {
  if (current.lifecycleState === 'FULFILLED' || current.lifecycleState === 'WAIVED') {
    return err(immutableInState(current.lifecycleState));
  }
  const actor = accountId('actor', context.actor);
  if (!actor.ok) return actor;

  const changed: FieldName[] = [];
  const before: Record<string, string | number | null> = {};
  const after: Record<string, string | number | null> = {};
  const next: { -readonly [K in keyof Commitment]: Commitment[K] } = { ...current };

  for (const name of EDITABLE_FIELDS) {
    const raw = patch[name];
    if (raw === undefined) continue;
    const validated = validateField(name, raw);
    if (!validated.ok) return validated;
    if (validated.value === current[name]) continue;
    changed.push(name);
    before[name] = current[name];
    after[name] = validated.value;
    (next as Record<string, unknown>)[name] = validated.value;
  }

  if (changed.length === 0) return ok({ commitment: current, change: NO_CHANGE });

  const commercial = changed.some((f) => COMMERCIAL_FIELDS.has(f));
  const isOpen = isOpenLifecycleState(current.lifecycleState);
  let reason: string | null = null;
  if (changeNeedsReason(current.lifecycleState, changed)) {
    const supplied = optionalText('reason', context.reason, MAX.reason);
    if (!supplied.ok) return supplied;
    if (supplied.value === null) return err(reasonRequired('renegotiate an active commitment'));
    reason = supplied.value;
  }

  next.customerKey = customerKey(next.customerOrgId, next.customerName);
  next.rowVersion = current.rowVersion + 1;
  next.updatedAt = context.now;
  next.updatedBy = actor.value;

  return ok({
    commitment: next,
    change: {
      kind: commercial && isOpen ? 'RENEGOTIATED' : 'UPDATED',
      changedFields: changed,
      before,
      after,
      reason,
      requiresReevaluation: changed.some((f) => REEVALUATION_FIELDS.has(f)),
    },
  });
}

/**
 * The only way the cached risk status changes. Forecast output is engine-owned: it is never part
 * of an edit patch, and it does not bump `rowVersion` (workers must not invalidate a user's edit).
 */
export function recordEvaluationStatus(
  current: Commitment,
  status: EvaluationStatus,
): Result<Commitment> {
  if (!isOpenLifecycleState(current.lifecycleState)) {
    return err(notEvaluable(current.lifecycleState));
  }
  return ok({ ...current, riskStatus: status });
}
