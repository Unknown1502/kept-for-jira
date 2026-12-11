import type { AuditEventType } from '../domain/audit/audit-event';
import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import { transition } from '../domain/commitments/commitment.lifecycle';
import type { LifecycleEvent } from '../domain/commitments/commitment.lifecycle';
import { applyEdit, createDraft } from '../domain/commitments/commitment.rules';
import type { CommitmentInput } from '../domain/commitments/commitment.rules';
import { computeExposure } from '../domain/forecast/exposure';
import type { ExposureSummary } from '../domain/forecast/exposure';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import { conflict, notFound, validationError } from '../domain/shared/domain-error';
import { parseDateOnly } from '../domain/shared/dates';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { AuditEvent } from '../domain/audit/audit-event';
import type { Caller, CommitmentFilter, CommitmentLink, Deps, PageRequest, SortKey } from './ports';
import { appendAudit, isEditor, requireEditor } from './support';
import { toView } from './views';
import type { CommitmentView, EditorCommitmentView } from './views';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;
const MAX_PAGE = 100;
const EXPOSURE_PAGE_CAP = 20;

function asRecord(value: unknown, field: string): Result<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? ok(value as Record<string, unknown>)
    : err(validationError(field, `${field} must be an object.`));
}

async function loadCommitment(deps: Deps, id: string): Promise<Result<Commitment>> {
  const found = await deps.commitments.getById(id);
  return found === null ? err(notFound('Commitment')) : ok(found);
}

const STALE = 'This commitment was changed by someone else. Reload and try again.';

/** Best effort: a lost enqueue is repaired by the daily sweep, so it must not fail the user's save. */
async function requestRecompute(deps: Deps, id: string, reason: string): Promise<void> {
  try {
    await deps.queue.enqueue(id, reason);
  } catch {
    deps.logger.warn('recompute.enqueue_failed', { commitmentId: id, reason });
  }
}

export async function createCommitment(
  deps: Deps,
  caller: Caller,
  input: unknown,
): Promise<Result<EditorCommitmentView>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const record = asRecord(input, 'commitment');
  if (!record.ok) return record;

  const created = createDraft(record.value as unknown as CommitmentInput, {
    id: deps.ids(),
    now: deps.clock.now(),
    actor: caller.accountId,
    isSynthetic: false,
  });
  if (!created.ok) return created;

  await deps.commitments.insert(created.value);
  await appendAudit(deps, {
    commitmentId: created.value.id,
    type: 'COMMITMENT_CREATED',
    actor: caller.accountId,
    before: null,
    after: {
      customerName: created.value.customerName,
      title: created.value.title,
      dueDate: created.value.dueDate,
      arr: created.value.arr,
    },
    correlationId: deps.ids(),
  });
  return ok(toView(created.value, null, true) as EditorCommitmentView);
}

async function runLifecycle(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
  build: (at: Commitment['updatedAt']) => LifecycleEvent,
): Promise<Result<EditorCommitmentView>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const current = await loadCommitment(deps, id);
  if (!current.ok) return current;
  if (current.value.rowVersion !== expectedRowVersion) return err(conflict(STALE));

  const event = build(deps.clock.now());
  const outcome = transition(current.value, event);
  if (!outcome.ok) return outcome;

  const cas = await deps.commitments.update(outcome.value.commitment, expectedRowVersion);
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));

  await appendAudit(deps, {
    commitmentId: id,
    type: outcome.value.auditType,
    actor: caller.accountId,
    before: outcome.value.before,
    after: outcome.value.after,
    correlationId: deps.ids(),
  });
  if (event.type === 'ACTIVATE') await requestRecompute(deps, id, 'activated');
  return ok(toView(outcome.value.commitment, null, true) as EditorCommitmentView);
}

export function activateCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
): Promise<Result<EditorCommitmentView>> {
  return runLifecycle(deps, caller, id, expectedRowVersion, (at) => ({
    type: 'ACTIVATE',
    actor: caller.accountId,
    at,
  }));
}

/** Waiving keeps the commitment and its history; it is never deleted. */
export function waiveCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
  reason: unknown,
): Promise<Result<EditorCommitmentView>> {
  return runLifecycle(deps, caller, id, expectedRowVersion, (at) => ({
    type: 'WAIVE',
    actor: caller.accountId,
    at,
    reason: typeof reason === 'string' ? reason : '',
  }));
}

export async function updateCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
  patch: unknown,
  reason?: unknown,
): Promise<Result<EditorCommitmentView>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const record = asRecord(patch, 'patch');
  if (!record.ok) return record;
  const current = await loadCommitment(deps, id);
  if (!current.ok) return current;
  if (current.value.rowVersion !== expectedRowVersion) return err(conflict(STALE));

  const edited = applyEdit(current.value, record.value, {
    actor: caller.accountId,
    now: deps.clock.now(),
    reason: typeof reason === 'string' ? reason : undefined,
  });
  if (!edited.ok) return edited;
  const { commitment, change } = edited.value;
  if (change.kind === 'NONE') return ok(toView(current.value, null, true) as EditorCommitmentView);

  const cas = await deps.commitments.update(commitment, expectedRowVersion);
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));

  const type: AuditEventType =
    change.kind === 'RENEGOTIATED' ? 'COMMITMENT_RENEGOTIATED' : 'COMMITMENT_UPDATED';
  await appendAudit(deps, {
    commitmentId: id,
    type,
    actor: caller.accountId,
    before: change.before,
    after: { ...change.after, ...(change.reason === null ? {} : { reason: change.reason }) },
    correlationId: deps.ids(),
  });
  if (change.requiresReevaluation) await requestRecompute(deps, id, 'edited');
  return ok(toView(commitment, null, true) as EditorCommitmentView);
}

export interface RenegotiationInput {
  readonly newDueDate: unknown;
  readonly reason: unknown;
  readonly newGraceDays?: unknown;
}

/**
 * Renegotiation moves the promise date with a mandatory reason. The previous date stays in the
 * audit trail (before/after), so the original promise is never lost.
 */
export async function renegotiateCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
  input: RenegotiationInput,
): Promise<Result<EditorCommitmentView>> {
  const date = typeof input.newDueDate === 'string' ? parseDateOnly(input.newDueDate) : null;
  if (!date?.ok) return err(validationError('newDueDate', 'newDueDate must be a real date.'));
  const patch: Record<string, unknown> = { dueDate: date.value };
  if (input.newGraceDays !== undefined) patch['graceDays'] = input.newGraceDays;
  const current = await deps.commitments.getById(id);
  if (current !== null && !isOpenLifecycleState(current.lifecycleState)) {
    return err(validationError('lifecycleState', 'Only an active commitment can be renegotiated.'));
  }
  return updateCommitment(deps, caller, id, expectedRowVersion, patch, input.reason);
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

export async function linkIssue(
  deps: Deps,
  caller: Caller,
  commitmentId: string,
  issueKey: unknown,
  role: unknown,
): Promise<Result<CommitmentLink>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) {
    return err(validationError('issueKey', 'issueKey must look like PROJ-123.'));
  }
  if (role !== 'PRIMARY' && role !== 'SUPPORTING') {
    return err(validationError('role', 'role must be PRIMARY or SUPPORTING.'));
  }
  const commitment = await loadCommitment(deps, commitmentId);
  if (!commitment.ok) return commitment;
  if (
    !isOpenLifecycleState(commitment.value.lifecycleState) &&
    commitment.value.lifecycleState !== 'DRAFT'
  ) {
    return err(validationError('lifecycleState', 'Links cannot change on a closed commitment.'));
  }

  // Resolved as the calling user: Jira permissions decide what may be linked.
  const resolved = await deps.issues.resolve(caller.accountId, issueKey);
  if (!resolved.ok) {
    return err(
      resolved.reason === 'NOT_FOUND' || resolved.reason === 'PERMISSION_DENIED'
        ? notFound('Issue')
        : validationError('issueKey', 'Jira is unavailable; try again.'),
    );
  }
  const link = await deps.links.add({
    commitmentId,
    issueId: resolved.issueId,
    issueKey: resolved.issueKey,
    role: role,
    createdAt: deps.clock.now(),
    createdBy: caller.accountId,
    removedAt: null,
    removedBy: null,
  });
  await appendAudit(deps, {
    commitmentId,
    type: 'LINK_ADDED',
    actor: caller.accountId,
    before: null,
    after: { issueKey: link.issueKey, role: link.role },
    correlationId: deps.ids(),
  });
  await requestRecompute(deps, commitmentId, 'link_added');
  return ok(link);
}

export async function unlinkIssue(
  deps: Deps,
  caller: Caller,
  commitmentId: string,
  issueId: string,
): Promise<Result<null>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const active = await deps.links.listActive(commitmentId);
  const existing = active.find((l) => l.issueId === issueId);
  if (existing === undefined) return err(notFound('Link'));
  await deps.links.remove(commitmentId, issueId, caller.accountId, deps.clock.now());
  await appendAudit(deps, {
    commitmentId,
    type: 'LINK_REMOVED',
    actor: caller.accountId,
    before: { issueKey: existing.issueKey, role: existing.role },
    after: null,
    correlationId: deps.ids(),
  });
  await requestRecompute(deps, commitmentId, 'link_removed');
  return ok(null);
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export type LedgerPreset = 'all' | 'active' | 'at-risk' | 'breached' | 'fulfilled' | 'unknown';

const OPEN: readonly LifecycleState[] = ['ACTIVE', 'DELIVERED_PENDING_ACCEPTANCE'];

const PRESETS: Readonly<Record<LedgerPreset, CommitmentFilter>> = {
  all: {},
  active: { lifecycle: OPEN },
  'at-risk': { lifecycle: OPEN, riskStatus: ['AT_RISK'] },
  breached: { lifecycle: OPEN, riskStatus: ['BREACHED'] },
  fulfilled: { lifecycle: ['FULFILLED'] },
  unknown: { lifecycle: OPEN, riskStatus: ['UNKNOWN'] },
};

const SORT_KEYS: readonly SortKey[] = ['dueDate', 'customerName', 'riskStatus', 'updatedAt'];

export interface LedgerQuery {
  readonly preset?: unknown;
  readonly ownerAccountId?: unknown;
  readonly customerKey?: unknown;
  readonly sortBy?: unknown;
  readonly direction?: unknown;
  readonly limit?: unknown;
  readonly offset?: unknown;
  readonly includeSynthetic?: unknown;
}

export interface LedgerPage {
  readonly items: readonly (CommitmentView | EditorCommitmentView)[];
  readonly total: number;
  /** Present only for editors: ARR-derived numbers must not reach other users. */
  readonly exposure?: ExposureSummary;
  readonly exposureTruncated?: boolean;
}

export async function listCommitments(
  deps: Deps,
  caller: Caller,
  query: LedgerQuery,
): Promise<Result<LedgerPage>> {
  const preset = (query.preset ?? 'all') as LedgerPreset;
  if (!(preset in PRESETS)) return err(validationError('preset', 'Unknown ledger view.'));
  const sortBy = (query.sortBy ?? 'dueDate') as SortKey;
  if (!SORT_KEYS.includes(sortBy)) return err(validationError('sortBy', 'Unknown sort key.'));
  const direction = query.direction === 'desc' ? 'desc' : 'asc';
  const limit = Math.min(
    MAX_PAGE,
    Math.max(1, Number.isInteger(query.limit) ? (query.limit as number) : 25),
  );
  const offset = Math.max(0, Number.isInteger(query.offset) ? (query.offset as number) : 0);

  const filter: CommitmentFilter = {
    ...PRESETS[preset],
    ...(typeof query.ownerAccountId === 'string' ? { ownerAccountId: query.ownerAccountId } : {}),
    ...(typeof query.customerKey === 'string' ? { customerKey: query.customerKey } : {}),
    includeSynthetic: query.includeSynthetic !== false,
  };
  const page: PageRequest = { limit, offset, sortBy, direction };
  const [editor, result] = await Promise.all([
    isEditor(deps, caller),
    deps.commitments.list(filter, page),
  ]);
  const evaluations = await deps.evaluations.latestFor(result.items.map((c) => c.id));
  const items = result.items.map((c) => toView(c, evaluations.get(c.id) ?? null, editor));
  if (!editor) return ok({ items, total: result.total });

  const exposure = await exposureFor(deps, filter.includeSynthetic === true);
  return ok({ items, total: result.total, ...exposure });
}

async function exposureFor(
  deps: Deps,
  includeSynthetic: boolean,
): Promise<{ exposure?: ExposureSummary; exposureTruncated?: boolean }> {
  const exposedStatuses: EvaluationStatus[] = ['AT_RISK', 'BREACHED'];
  const all: Commitment[] = [];
  let offset = 0;
  let truncated = false;
  for (let i = 0; i < EXPOSURE_PAGE_CAP; i += 1) {
    const page = await deps.commitments.list(
      { lifecycle: OPEN, riskStatus: exposedStatuses, includeSynthetic },
      { limit: MAX_PAGE, offset, sortBy: 'dueDate', direction: 'asc' },
    );
    all.push(...page.items);
    offset += page.items.length;
    if (offset >= page.total || page.items.length === 0) break;
    truncated = i === EXPOSURE_PAGE_CAP - 1;
  }
  const items = all.map((c) => ({
    commitmentId: c.id,
    customerKey: c.customerKey,
    customerName: c.customerName,
    dueDate: c.dueDate,
    arr: c.arr,
    lifecycleState: c.lifecycleState,
    riskStatus: c.riskStatus,
    isSynthetic: c.isSynthetic,
  }));
  const summary = computeExposure(items, { includeSynthetic });
  return summary.ok ? { exposure: summary.value, exposureTruncated: truncated } : {};
}

export interface AuditEntry {
  readonly type: AuditEvent['type'];
  readonly actor: string;
  readonly at: AuditEvent['at'];
  /** Editors only: payloads can contain ARR. */
  readonly beforeJson?: string | null;
  readonly afterJson?: string | null;
}

export interface CommitmentDetail {
  readonly commitment: CommitmentView | EditorCommitmentView;
  readonly links: readonly Pick<CommitmentLink, 'issueId' | 'issueKey' | 'role'>[];
  readonly history: readonly AuditEntry[];
  readonly explanation: { readonly reasonCodes: readonly string[] } | null;
}

export async function getCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
): Promise<Result<CommitmentDetail>> {
  const found = await loadCommitment(deps, id);
  if (!found.ok) return found;
  const [editor, latest, links, events] = await Promise.all([
    isEditor(deps, caller),
    deps.evaluations.latest(id),
    deps.links.listActive(id),
    deps.audit.listByCommitment(id, 100),
  ]);
  let reasonCodes: readonly string[] | null = null;
  if (latest !== null) {
    try {
      const parsed = JSON.parse(latest.snapshotJson) as { reasonCodes?: string[] };
      reasonCodes = parsed.reasonCodes ?? [];
    } catch {
      reasonCodes = null;
    }
  }
  return ok({
    commitment: toView(found.value, latest, editor),
    links: links.map((l) => ({ issueId: l.issueId, issueKey: l.issueKey, role: l.role })),
    history: events.map((e) =>
      editor
        ? {
            type: e.type,
            actor: e.actor,
            at: e.at,
            beforeJson: e.beforeJson,
            afterJson: e.afterJson,
          }
        : { type: e.type, actor: e.actor, at: e.at },
    ),
    explanation: reasonCodes === null ? null : { reasonCodes },
  });
}
