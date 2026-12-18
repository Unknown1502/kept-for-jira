import type { AuditEventType } from '../domain/audit/audit-event';
import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import { transition } from '../domain/commitments/commitment.lifecycle';
import type { LifecycleEvent } from '../domain/commitments/commitment.lifecycle';
import { applyEdit, createDraft } from '../domain/commitments/commitment.rules';
import type { CommitmentInput } from '../domain/commitments/commitment.rules';
import { conflict, notFound, validationError } from '../domain/shared/domain-error';
import { parseDateOnly } from '../domain/shared/dates';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type {
  Caller,
  CommitmentFilter,
  CommitmentLink,
  Deps,
  IssueSummary,
  ProjectSummary,
  PageRequest,
  SortKey,
} from './ports';
import { loadAuditEntries } from './audit-history';
import type { AuditEntry } from './audit-history';
import { isEditor, persistChange, requireEditor, settlePendingFor } from './support';
import { syncIssueProperty } from './issue-property-sync';
import { allocateReference } from './references';
import { linkAddedPayload } from './redo-events';
import { toView } from './views';
import type { CommitmentView, EditorCommitmentView } from './views';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;
const MAX_PAGE = 100;

function asRecord(value: unknown, field: string): Result<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? ok(value as Record<string, unknown>)
    : err(validationError(field, `${field} must be an object.`));
}

async function loadCommitment(deps: Deps, id: string): Promise<Result<Commitment>> {
  const found = await deps.commitments.getById(id);
  return found === null ? err(notFound('Commitment')) : ok(found);
}

const FINALISING = 'A previous change is still being finalised. Try again in a moment.';

/** A link change touches no commitment field, but it must claim the outbox slot, so it bumps the version. */
function touched(c: Commitment, caller: Caller, at: Commitment['updatedAt']): Commitment {
  return { ...c, rowVersion: c.rowVersion + 1, updatedAt: at, updatedBy: caller.accountId };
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
  /** Internal only (never from a payload): a pre-minted id, so a retried approval can find it. */
  options: { readonly id?: string } = {},
): Promise<Result<EditorCommitmentView>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const record = asRecord(input, 'commitment');
  if (!record.ok) return record;

  const reference = await allocateReference(deps, caller.accountId);
  const created = createDraft(record.value as unknown as CommitmentInput, {
    id: options.id ?? deps.ids(),
    now: deps.clock.now(),
    actor: caller.accountId,
    isSynthetic: false,
    reference,
  });
  if (!created.ok) return created;

  await persistChange(deps, {
    commitment: created.value,
    expectedRowVersion: null,
    audit: {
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
    },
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

  const cas = await persistChange(deps, {
    commitment: outcome.value.commitment,
    expectedRowVersion,
    audit: {
      type: outcome.value.auditType,
      actor: caller.accountId,
      before: outcome.value.before,
      after: outcome.value.after,
      correlationId: deps.ids(),
    },
  });
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));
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

/** Handoff rule: a waiver needs a reason of at least 15 characters. */
export const MIN_WAIVER_REASON = 15;

/** Waiving keeps the commitment and its history; it is never deleted. */
export async function waiveCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
  expectedRowVersion: number,
  reason: unknown,
): Promise<Result<EditorCommitmentView>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  if (typeof reason !== 'string' || reason.trim().length < MIN_WAIVER_REASON) {
    return err(
      validationError(
        'reason',
        `Give a reason of at least ${String(MIN_WAIVER_REASON)} characters.`,
      ),
    );
  }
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

  const type: AuditEventType =
    change.kind === 'RENEGOTIATED' ? 'COMMITMENT_RENEGOTIATED' : 'COMMITMENT_UPDATED';
  const cas = await persistChange(deps, {
    commitment,
    expectedRowVersion,
    audit: {
      type,
      actor: caller.accountId,
      before: change.before,
      after: { ...change.after, ...(change.reason === null ? {} : { reason: change.reason }) },
      correlationId: deps.ids(),
    },
  });
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));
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
  const added = await addLink(deps, caller, commitmentId, issueKey, role);
  if (!added.ok) return added;
  if (added.value.created) await requestRecompute(deps, commitmentId, 'link_added');
  return ok(added.value.link);
}

export interface AddedLink {
  readonly link: CommitmentLink;
  /** False when the issue was already linked with that role (a no-op). */
  readonly created: boolean;
}

/**
 * Links an issue after the CALLER'S authorization has been checked by the entry point (editors via
 * `linkIssue`). The issue is still resolved as the caller, so
 * Jira's own permissions decide what may be linked. Not exposed through the API.
 */
export async function addLink(
  deps: Deps,
  caller: Caller,
  commitmentId: string,
  issueKey: unknown,
  role: unknown,
): Promise<Result<AddedLink>> {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) {
    return err(validationError('issueKey', 'issueKey must look like PROJ-123.'));
  }
  if (role !== 'PRIMARY' && role !== 'SUPPORTING') {
    return err(validationError('role', 'role must be PRIMARY or SUPPORTING.'));
  }
  const settled = await settlePendingFor(deps, commitmentId);
  if (!settled) return err(conflict(FINALISING));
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
  // Linking what is already linked is a no-op (also the retry of a call whose reply was lost).
  const already = (await deps.links.listActive(commitmentId)).find(
    (l) => l.issueId === resolved.issueId,
  );
  if (already !== undefined) {
    return already.role === role
      ? ok({ link: already, created: false })
      : err(validationError('role', `Already linked as ${already.role}; unlink it first.`));
  }
  const link: CommitmentLink = {
    commitmentId,
    issueId: resolved.issueId,
    issueKey: resolved.issueKey,
    role: role,
    createdAt: deps.clock.now(),
    createdBy: caller.accountId,
    removedAt: null,
    removedBy: null,
  };
  const cas = await persistChange(deps, {
    commitment: touched(commitment.value, caller, link.createdAt),
    expectedRowVersion: commitment.value.rowVersion,
    audit: {
      type: 'LINK_ADDED',
      actor: caller.accountId,
      before: null,
      after: linkAddedPayload(link),
      correlationId: deps.ids(),
    },
    effect: async () => {
      await deps.links.add(link);
    },
  });
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));
  await syncIssueProperty(deps, link.issueId);
  return ok({ link, created: true });
}

/** Editors pick work to link by searching Jira as themselves; Jira decides what they may see. */
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,49}$/;

export async function searchIssues(
  deps: Deps,
  caller: Caller,
  query: unknown,
  /** Optional project to search in; with one, the text may be empty (newest issues first). */
  projectKey?: unknown,
): Promise<Result<readonly IssueSummary[]>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  let project: string | null = null;
  if (projectKey !== undefined && projectKey !== null && projectKey !== '') {
    if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
      return err(validationError('projectKey', 'Choose a project from the list.'));
    }
    project = projectKey;
  }
  const minimum = project === null ? 2 : 0;
  if (typeof query !== 'string' || query.trim().length < minimum || query.length > 100) {
    return err(
      validationError(
        'query',
        project === null
          ? 'Type at least 2 characters (at most 100).'
          : 'Use at most 100 characters.',
      ),
    );
  }
  const found = await deps.issueSearch.search(caller.accountId, query, 10, project);
  return found.ok
    ? ok(found.issues)
    : err(validationError('query', 'Jira could not be searched right now. Try again.'));
}

/** Editors choose the project to search in; Jira returns only projects they can browse. */
export async function listProjects(
  deps: Deps,
  caller: Caller,
  query: unknown,
): Promise<Result<readonly ProjectSummary[]>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const text = query ?? '';
  if (typeof text !== 'string' || text.length > 100) {
    return err(validationError('query', 'Use at most 100 characters.'));
  }
  const found = await deps.projects.list(caller.accountId, text, 30);
  if (found.ok) return ok(found.projects);
  return err(
    validationError(
      'query',
      found.reason === 'PERMISSION_DENIED'
        ? 'Jira did not allow Kept to list your projects.'
        : 'Jira projects could not be loaded right now. Try again.',
    ),
  );
}

export async function unlinkIssue(
  deps: Deps,
  caller: Caller,
  commitmentId: string,
  issueId: string,
): Promise<Result<null>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const settled = await settlePendingFor(deps, commitmentId);
  if (!settled) return err(conflict(FINALISING));
  const commitment = await loadCommitment(deps, commitmentId);
  if (!commitment.ok) return commitment;
  const active = await deps.links.listActive(commitmentId);
  const existing = active.find((l) => l.issueId === issueId);
  if (existing === undefined) return err(notFound('Link'));
  const removedAt = deps.clock.now();
  const cas = await persistChange(deps, {
    commitment: touched(commitment.value, caller, removedAt),
    expectedRowVersion: commitment.value.rowVersion,
    audit: {
      type: 'LINK_REMOVED',
      actor: caller.accountId,
      before: { issueId: existing.issueId, issueKey: existing.issueKey, role: existing.role },
      after: { removedAt, removedBy: caller.accountId },
      correlationId: deps.ids(),
    },
    effect: async () => {
      await deps.links.remove(commitmentId, issueId, caller.accountId, removedAt);
    },
  });
  if (cas !== 'OK') return err(cas === 'NOT_FOUND' ? notFound('Commitment') : conflict(STALE));
  await syncIssueProperty(deps, issueId);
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
}

export interface LedgerPage {
  readonly items: readonly (CommitmentView | EditorCommitmentView)[];
  readonly total: number;
}

export async function listCommitments(
  deps: Deps,
  caller: Caller,
  query: LedgerQuery,
): Promise<Result<LedgerPage>> {
  const preset = (query.preset ?? 'all') as LedgerPreset;
  // Own keys only: `in` would also accept inherited names such as "constructor".
  if (typeof preset !== 'string' || !Object.prototype.hasOwnProperty.call(PRESETS, preset))
    return err(validationError('preset', 'Unknown ledger view.'));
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
  };
  const page: PageRequest = { limit, offset, sortBy, direction };
  const [editor, result] = await Promise.all([
    isEditor(deps, caller),
    deps.commitments.list(filter, page),
  ]);
  const evaluations = await deps.evaluations.latestFor(result.items.map((c) => c.id));
  const items = result.items.map((c) => toView(c, evaluations.get(c.id) ?? null, editor));
  return ok({ items, total: result.total });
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
  const editor = await isEditor(deps, caller);
  const [latest, links, history] = await Promise.all([
    deps.evaluations.latest(id),
    deps.links.listActive(id),
    loadAuditEntries(deps, id, editor),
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
    history,
    explanation: reasonCodes === null ? null : { reasonCodes },
  });
}
