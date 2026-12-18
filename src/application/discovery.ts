import { parseDateOnly } from '../domain/shared/dates';
import type { DateOnly } from '../domain/shared/dates';
import {
  conflict,
  dependencyFailed,
  forbidden,
  notFound,
  validationError,
} from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import {
  buildDiscoveryJql,
  describeRules,
  DISCOVERY_RULES_KEY,
  readDiscoveryRules,
} from './discovery-rules';
import type { DiscoveryRules } from './discovery-rules';
import { activateCommitment, createCommitment, linkIssue } from './ledger-service';
import type { Caller, Deps, DiscoveredIssue } from './ports';
import { appendAudit, requireEditor } from './support';
import { commitmentReference } from './views';

/**
 * Auto-discovery (ADR 0019). Kept suggests Jira issues that *may* be customer commitments, using
 * rules an administrator configured; an editor decides. Nothing becomes a commitment without that
 * decision, and nothing contractual is invented: a customer or contract date that Jira does not
 * hold in a mapped field stays missing until the editor supplies it.
 *
 * Candidates are not stored. The inbox runs the rules' JQL as the person opening it, so Jira's own
 * permissions decide what they see. Only decisions are stored (settings key `discovery:<issueId>`),
 * written with compare-and-set so two approvals of one issue cannot both succeed.
 */

/** Issues shown per inbox load, most recently updated first. */
export const DISCOVERY_LIMIT = 50;
const DECISION_PREFIX = 'discovery:';
/** An approval that started and never finished (a crash) may be taken over after this long. */
const STALE_APPROVAL_MS = 10 * 60 * 1000;
const MAX_REASON = 500;
const MIN_REJECT_REASON = 5;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;

type DecisionState = 'OPEN' | 'APPROVING' | 'APPROVED' | 'REJECTED' | 'DISMISSED';

interface Decision {
  readonly state: DecisionState;
  readonly issueKey: string;
  readonly by: string;
  readonly at: string;
  readonly reason: string | null;
  readonly commitmentId: string | null;
}

const STATES: readonly DecisionState[] = ['OPEN', 'APPROVING', 'APPROVED', 'REJECTED', 'DISMISSED'];

function parseDecision(raw: string | null | undefined): Decision | null {
  if (raw === null || raw === undefined) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const state = STATES.find((s) => s === v['state']);
    if (state === undefined) return null;
    const textOr = (x: unknown): string | null => (typeof x === 'string' ? x : null);
    return {
      state,
      issueKey: textOr(v['issueKey']) ?? '',
      by: textOr(v['by']) ?? '',
      at: textOr(v['at']) ?? '',
      reason: textOr(v['reason']),
      commitmentId: textOr(v['commitmentId']),
    };
  } catch {
    return null;
  }
}

const decisionKey = (issueId: string): string => `${DECISION_PREFIX}${issueId}`;

function isFreshApproval(d: Decision | null, nowMs: number): boolean {
  if (d?.state !== 'APPROVING') return false;
  const at = Date.parse(d.at);
  return Number.isFinite(at) && nowMs - at < STALE_APPROVAL_MS;
}

// ---------------------------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------------------------

export type CandidateStatus =
  'NEW' | 'NEEDS_REVIEW' | 'ALREADY_TRACKED' | 'APPROVING' | 'APPROVED' | 'REJECTED' | 'DISMISSED';

export interface DiscoveryCandidate {
  readonly issueId: string;
  readonly issueKey: string;
  readonly summary: string;
  readonly projectKey: string;
  readonly issueType: string;
  readonly statusName: string;
  readonly assigneeName: string | null;
  readonly fixVersions: readonly string[];
  /** The Jira due date: shown for context, never used as the contract date. */
  readonly jiraDueDate: string | null;
  /** From the mapped customer field; null when unmapped or empty. */
  readonly customerReference: string | null;
  /** From the mapped contract-date field; null when unmapped, empty or unreadable. */
  readonly contractDate: DateOnly | null;
  /** The contract-date field holds something that is not a date. */
  readonly contractDateUnreadable: boolean;
  /** Which rules matched this issue, in words. */
  readonly reasons: readonly string[];
  readonly missing: readonly ('CUSTOMER' | 'CONTRACT_DATE')[];
  readonly status: CandidateStatus;
  /** Commitments already linked to this issue. */
  readonly trackedBy: readonly { readonly id: string; readonly reference: string }[];
  readonly decision: {
    readonly by: string;
    readonly at: string;
    readonly reason: string | null;
  } | null;
  readonly updatedAt: string | null;
}

export interface DiscoveryInbox {
  readonly state: 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'READY';
  /** The rules in words; empty when not configured. */
  readonly rules: readonly string[];
  /** Why the inbox is not ready, in words; null when READY. */
  readonly message: string | null;
  readonly generatedAt: string;
  readonly candidates: readonly DiscoveryCandidate[];
  /** Jira has more matches than the inbox shows. */
  readonly more: boolean;
  /** The caller is a Jira administrator and can change the rules in Settings. */
  readonly canConfigure: boolean;
}

const UNAVAILABLE: Record<
  'INVALID_QUERY' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED',
  string
> = {
  INVALID_QUERY:
    'Jira could not run the discovery rules. Check the label, the field ids and the JQL in Settings.',
  PERMISSION_DENIED: 'Jira refused the discovery search for your account.',
  RATE_LIMITED: 'Jira is busy. Try again in a minute.',
  FETCH_FAILED:
    'Jira could not be reached. Nothing is listed rather than a list that may be incomplete.',
};

function readCustomer(value: unknown): string | null {
  const one = (v: unknown): string | null => {
    if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
    if (typeof v === 'object' && v !== null) {
      const r = v as Record<string, unknown>;
      for (const k of ['value', 'name', 'displayName']) {
        const t = r[k];
        if (typeof t === 'string' && t.trim() !== '') return t.trim();
      }
    }
    return null;
  };
  const parts = Array.isArray(value) ? value.slice(0, 3).map(one) : [one(value)];
  const text = parts.filter((p): p is string => p !== null).join(', ');
  return text === '' ? null : text.slice(0, 255);
}

function readContractDate(value: unknown): { date: DateOnly | null; unreadable: boolean } {
  if (value === null || value === undefined || value === '')
    return { date: null, unreadable: false };
  if (typeof value !== 'string') return { date: null, unreadable: true };
  const parsed = parseDateOnly(value.slice(0, 10));
  return parsed.ok && /^\d{4}-\d{2}-\d{2}($|T)/.test(value)
    ? { date: parsed.value, unreadable: false }
    : { date: null, unreadable: true };
}

function reasonsFor(issue: DiscoveredIssue, rules: DiscoveryRules): string[] {
  const reasons: string[] = [];
  if (rules.label !== null && issue.labels.includes(rules.label)) {
    reasons.push(`Has the label ${rules.label}`);
  }
  const filled = (field: string | null): boolean =>
    field !== null && readCustomer(issue.extra[field]) !== null;
  if (rules.contractDateField !== null && issue.extra[rules.contractDateField] != null) {
    reasons.push('Has a promised date in the contract date field');
  }
  if (filled(rules.customerField)) reasons.push('Names a customer in the customer field');
  if (reasons.length === 0 && rules.jql !== null) reasons.push('Matches the discovery JQL');
  return reasons;
}

async function isAdmin(deps: Deps, caller: Caller): Promise<boolean> {
  try {
    return await deps.authorizer.isJiraAdmin(caller.accountId);
  } catch {
    return false;
  }
}

/**
 * READ ONLY. Editors only: suggestions lead to creating commitments, which only editors may do.
 * Nothing is written by opening the inbox.
 */
export async function getDiscoveryInbox(
  deps: Deps,
  caller: Caller,
): Promise<Result<DiscoveryInbox>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const generatedAt = deps.clock.now();
  const [stored, canConfigure] = await Promise.all([
    deps.settings.get(DISCOVERY_RULES_KEY),
    isAdmin(deps, caller),
  ]);
  const rules = readDiscoveryRules(stored);
  const jql = rules === null ? null : buildDiscoveryJql(rules);
  const base = { generatedAt, candidates: [], more: false, canConfigure };
  if (rules === null || jql === null) {
    return ok({
      ...base,
      state: 'NOT_CONFIGURED',
      rules: rules === null ? [] : describeRules(rules),
      message:
        rules === null
          ? 'No discovery rules are set up yet. A Jira administrator sets them in Settings.'
          : 'Discovery is switched off in Settings.',
    });
  }

  const extraFields = [rules.contractDateField, rules.customerField].filter(
    (f): f is string => f !== null,
  );
  const found = await deps.issueSearch.discover(
    caller.accountId,
    jql,
    extraFields,
    DISCOVERY_LIMIT,
  );
  if (!found.ok) {
    deps.logger.warn('discovery.search_failed', { reason: found.reason });
    return ok({
      ...base,
      state: 'UNAVAILABLE',
      rules: describeRules(rules),
      message: UNAVAILABLE[found.reason],
    });
  }

  const issues = found.issues;
  const [decisions, linked] = await Promise.all([
    deps.settings.getMany(issues.map((i) => decisionKey(i.issueId))),
    Promise.all(issues.map((i) => deps.links.commitmentIdsForIssue(i.issueId))),
  ]);
  const trackedIds = [...new Set(linked.flat())];
  const tracked = new Map<string, string>();
  for (const c of await Promise.all(trackedIds.map((id) => deps.commitments.getById(id)))) {
    if (c !== null) tracked.set(c.id, commitmentReference(c.id, c.reference));
  }

  const nowMs = Date.parse(generatedAt);
  const candidates = issues.map((issue, index): DiscoveryCandidate => {
    const decision = parseDecision(decisions.get(decisionKey(issue.issueId)));
    const customerReference =
      rules.customerField === null ? null : readCustomer(issue.extra[rules.customerField]);
    const contract =
      rules.contractDateField === null
        ? { date: null, unreadable: false }
        : readContractDate(issue.extra[rules.contractDateField]);
    const missing: ('CUSTOMER' | 'CONTRACT_DATE')[] = [];
    if (customerReference === null) missing.push('CUSTOMER');
    if (contract.date === null) missing.push('CONTRACT_DATE');
    const trackedBy = (linked[index] ?? []).map((id) => ({
      id,
      reference: tracked.get(id) ?? commitmentReference(id),
    }));

    let status: CandidateStatus;
    if (decision?.state === 'APPROVED') status = 'APPROVED';
    else if (isFreshApproval(decision, nowMs)) status = 'APPROVING';
    else if (trackedBy.length > 0) status = 'ALREADY_TRACKED';
    else if (decision?.state === 'REJECTED') status = 'REJECTED';
    else if (decision?.state === 'DISMISSED') status = 'DISMISSED';
    else status = missing.length > 0 ? 'NEEDS_REVIEW' : 'NEW';

    return {
      issueId: issue.issueId,
      issueKey: issue.issueKey,
      summary: issue.summary,
      projectKey: issue.projectKey,
      issueType: issue.issueType,
      statusName: issue.statusName,
      assigneeName: issue.assigneeName,
      fixVersions: issue.fixVersions.map((v) => v.name),
      jiraDueDate: issue.dueDate,
      customerReference,
      contractDate: contract.date,
      contractDateUnreadable: contract.unreadable,
      reasons: reasonsFor(issue, rules),
      missing,
      status,
      trackedBy,
      decision:
        decision === null || decision.state === 'OPEN'
          ? null
          : { by: decision.by, at: decision.at, reason: decision.reason },
      updatedAt: issue.updatedAt,
    };
  });

  return ok({
    ...base,
    state: 'READY',
    rules: describeRules(rules),
    message: null,
    candidates,
    more: found.more,
  });
}

// ---------------------------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------------------------

async function resolveIssue(
  deps: Deps,
  caller: Caller,
  issueKey: unknown,
): Promise<Result<{ issueId: string; issueKey: string }>> {
  if (typeof issueKey !== 'string' || !ISSUE_KEY_RE.test(issueKey)) {
    return err(validationError('issueKey', 'issueKey must look like PROJ-123.'));
  }
  const r = await deps.issues.resolve(caller.accountId, issueKey);
  if (r.ok) return ok({ issueId: r.issueId, issueKey: r.issueKey });
  if (r.reason === 'NOT_FOUND') return err(notFound('Jira issue'));
  if (r.reason === 'PERMISSION_DENIED') return err(forbidden('You cannot see this Jira issue.'));
  return err(dependencyFailed('Jira could not be reached. Try again.'));
}

function decisionJson(d: Decision): string {
  return JSON.stringify(d);
}

export interface ApprovalResult {
  readonly commitmentId: string;
  readonly reference: string;
  readonly linked: boolean;
  readonly activated: boolean;
  /** What did not complete, in words; null when everything did. */
  readonly notice: string | null;
}

/**
 * Turns one suggested Jira issue into exactly one commitment: the editor supplies (or corrects)
 * the commitment fields, Kept creates it, links the issue as primary work and, if asked, activates
 * it so the normal forecast runs. The decision is claimed first with compare-and-set, so a double
 * click, a retry or a second editor cannot create a second commitment for the same issue.
 */
export async function approveDiscoveryCandidate(
  deps: Deps,
  caller: Caller,
  payload: unknown,
): Promise<Result<ApprovalResult>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const p =
    typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const commitment = p['commitment'];
  if (typeof commitment !== 'object' || commitment === null || Array.isArray(commitment)) {
    return err(validationError('commitment', 'commitment must be an object.'));
  }
  const activate = p['activate'] === true;
  const issue = await resolveIssue(deps, caller, p['issueKey']);
  if (!issue.ok) return issue;
  const { issueId, issueKey } = issue.value;

  const key = decisionKey(issueId);
  const raw = await deps.settings.get(key);
  const current = parseDecision(raw);
  const nowIso = deps.clock.now();
  if (current?.state === 'APPROVED') {
    return err(conflict('This Jira issue was already approved as a commitment.'));
  }
  if (isFreshApproval(current, Date.parse(nowIso))) {
    return err(conflict('Someone is approving this Jira issue right now. Reload in a minute.'));
  }
  // A stale claim (an approval that crashed) names the commitment it was creating: reuse that id,
  // so finishing the approval can never leave a second commitment behind.
  const resumeId = current?.state === 'APPROVING' ? current.commitmentId : null;
  const already = await deps.links.commitmentIdsForIssue(issueId);
  if (already.some((id) => id !== resumeId)) {
    return err(conflict('This Jira issue is already linked to a commitment.'));
  }

  const plannedId = resumeId ?? deps.ids();
  const approving: Decision = {
    state: 'APPROVING',
    issueKey,
    by: caller.accountId,
    at: nowIso,
    reason: null,
    commitmentId: plannedId,
  };
  if (
    !(await deps.settings.compareAndSet(
      key,
      raw,
      decisionJson(approving),
      caller.accountId,
      nowIso,
    ))
  ) {
    return err(conflict('This suggestion changed while you were looking at it. Reload it.'));
  }
  const release = async (): Promise<void> => {
    // Give the claim back so the editor can correct the form and try again.
    await deps.settings.compareAndSet(
      key,
      decisionJson(approving),
      raw ?? decisionJson({ ...approving, state: 'OPEN' }),
      caller.accountId,
      deps.clock.now(),
    );
  };

  // A crashed earlier approval may have left its commitment behind: finish that one, never a copy.
  const orphan = resumeId === null ? null : await deps.commitments.getById(resumeId);
  let created: { id: string; reference: string; lifecycle: string };
  if (orphan !== null) {
    created = {
      id: orphan.id,
      reference: commitmentReference(orphan.id, orphan.reference),
      lifecycle: orphan.lifecycleState,
    };
  } else {
    const made = await createCommitment(deps, caller, commitment, { id: plannedId });
    if (!made.ok) {
      await release();
      return made;
    }
    created = {
      id: made.value.id,
      reference: made.value.reference,
      lifecycle: made.value.lifecycleState,
    };
  }

  const notices: string[] = [];
  const links = await deps.links.listActive(created.id);
  let linked = links.some((l) => l.issueId === issueId);
  if (!linked) {
    const link = await linkIssue(deps, caller, created.id, issueKey, 'PRIMARY');
    linked = link.ok;
    if (!link.ok) notices.push(`Linking ${issueKey} failed: ${link.error.message}`);
  }
  let activated = created.lifecycle === 'ACTIVE';
  if (activate && !activated) {
    const latest = await deps.commitments.getById(created.id);
    const result =
      latest === null
        ? null
        : await activateCommitment(deps, caller, created.id, latest.rowVersion);
    activated = result?.ok === true;
    if (!activated) {
      notices.push(
        `It was saved as a Draft: ${result !== null && !result.ok ? result.error.message : 'activation failed'}`,
      );
    }
  }

  const approvedAt = deps.clock.now();
  const approved: Decision = {
    ...approving,
    state: 'APPROVED',
    at: approvedAt,
    commitmentId: created.id,
  };
  await deps.settings.compareAndSet(
    key,
    decisionJson(approving),
    decisionJson(approved),
    caller.accountId,
    approvedAt,
  );
  await appendAudit(deps, {
    commitmentId: created.id,
    type: 'DISCOVERY_APPROVED',
    actor: caller.accountId,
    before: null,
    after: { issueKey, issueId },
    correlationId: deps.ids(),
  });

  return ok({
    commitmentId: created.id,
    reference: created.reference,
    linked,
    activated,
    notice: notices.length === 0 ? null : notices.join(' '),
  });
}

export type CandidateDecision = 'REJECT' | 'DISMISS' | 'REOPEN';

const AUDIT_TYPE = {
  REJECT: 'DISCOVERY_REJECTED',
  DISMISS: 'DISCOVERY_DISMISSED',
  REOPEN: 'DISCOVERY_REOPENED',
} as const;

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 32 && c !== 10) return true;
  }
  return false;
}

/**
 * Reject (with a reason), dismiss, or reopen a suggestion. Approved suggestions cannot be changed
 * here: the commitment exists and is managed in the ledger.
 */
export async function decideDiscoveryCandidate(
  deps: Deps,
  caller: Caller,
  payload: unknown,
): Promise<Result<{ readonly status: CandidateStatus }>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const p =
    typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const decision = p['decision'];
  if (decision !== 'REJECT' && decision !== 'DISMISS' && decision !== 'REOPEN') {
    return err(validationError('decision', 'decision must be REJECT, DISMISS or REOPEN.'));
  }
  const rawReason = p['reason'];
  if (rawReason !== undefined && rawReason !== null && typeof rawReason !== 'string') {
    return err(validationError('reason', 'reason must be text.'));
  }
  const reason = typeof rawReason === 'string' && rawReason.trim() !== '' ? rawReason.trim() : null;
  if (reason !== null && (reason.length > MAX_REASON || hasControlCharacter(reason))) {
    return err(validationError('reason', `A reason is at most ${String(MAX_REASON)} characters.`));
  }
  if (decision === 'REJECT' && (reason === null || reason.length < MIN_REJECT_REASON)) {
    return err(validationError('reason', 'Say why this is not a customer commitment.'));
  }

  const issue = await resolveIssue(deps, caller, p['issueKey']);
  if (!issue.ok) return issue;
  const { issueId, issueKey } = issue.value;
  const key = decisionKey(issueId);
  const raw = await deps.settings.get(key);
  const current = parseDecision(raw);
  const at = deps.clock.now();

  if (current?.state === 'APPROVED' || isFreshApproval(current, Date.parse(at))) {
    return err(conflict('This suggestion was approved; manage the commitment in the ledger.'));
  }
  if (decision === 'REOPEN' && current?.state !== 'REJECTED' && current?.state !== 'DISMISSED') {
    return err(conflict('Only a rejected or dismissed suggestion can be reopened.'));
  }

  const next: Decision = {
    state: decision === 'REJECT' ? 'REJECTED' : decision === 'DISMISS' ? 'DISMISSED' : 'OPEN',
    issueKey,
    by: caller.accountId,
    at,
    reason: decision === 'REOPEN' ? null : reason,
    commitmentId: null,
  };
  if (!(await deps.settings.compareAndSet(key, raw, decisionJson(next), caller.accountId, at))) {
    return err(conflict('This suggestion changed while you were looking at it. Reload it.'));
  }
  await appendAudit(deps, {
    commitmentId: null,
    type: AUDIT_TYPE[decision],
    actor: caller.accountId,
    before: current === null ? null : { state: current.state },
    after: { issueKey, issueId, state: next.state, reason: next.reason },
    correlationId: deps.ids(),
  });
  return ok({ status: next.state === 'OPEN' ? 'NEW' : next.state });
}
