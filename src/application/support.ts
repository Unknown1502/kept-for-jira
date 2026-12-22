import { createAuditEvent } from '../domain/audit/audit-event';
import type { AuditEvent, AuditEventType } from '../domain/audit/audit-event';
import type { Commitment } from '../domain/commitments/commitment.entity';
import { deterministicUuid } from '../domain/shared/ids';
import { DEFAULT_FORECAST_CONFIG } from '../domain/forecast/forecast.types';
import type { ForecastConfig } from '../domain/forecast/forecast.types';
import type { StoredEvaluation } from './ports';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import { forbidden } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { CasResult, Caller, Deps } from './ports';
import { PersistenceError } from './errors';
import { redoLinkAdded, redoLinkRemoved } from './redo-events';

export const SETTING_KEYS = {
  riskMarginDays: 'risk_margin_days',
  unplannedWindowDays: 'unplanned_window_days',
} as const;

/** Fails closed: any error resolving group membership means "not an editor". */
export async function isEditor(deps: Deps, caller: Caller): Promise<boolean> {
  try {
    return await deps.authorizer.isEditor(caller.accountId);
  } catch {
    // No account ID in the log (ADR 0024): the event alone is the signal.
    deps.logger.error('authz.editor_check_failed', {});
    return false;
  }
}

export async function requireEditor(deps: Deps, caller: Caller): Promise<Result<null>> {
  return (await isEditor(deps, caller))
    ? ok(null)
    : err(forbidden('Only Commitment Editors can perform this action.'));
}

/**
 * Jira "Administer Jira" permission, asked of Jira for the platform-supplied caller. Fails closed:
 * an error checking it means "not an administrator". Never derived from anything the client sends.
 */
export async function requireAdmin(
  deps: Deps,
  caller: Caller,
  message = 'Only Jira administrators can change settings.',
): Promise<Result<null>> {
  let admin = false;
  try {
    admin = await deps.authorizer.isJiraAdmin(caller.accountId);
  } catch {
    deps.logger.error('authz.admin_check_failed', {});
  }
  return admin ? ok(null) : err(forbidden(message));
}

function intSetting(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export async function loadForecastConfig(deps: Deps): Promise<ForecastConfig> {
  const [margin, window] = await Promise.all([
    deps.settings.get(SETTING_KEYS.riskMarginDays),
    deps.settings.get(SETTING_KEYS.unplannedWindowDays),
  ]);
  return {
    ...DEFAULT_FORECAST_CONFIG,
    riskMarginDays: intSetting(margin, DEFAULT_FORECAST_CONFIG.riskMarginDays, 0, 365),
    unplannedWindowDays: intSetting(window, DEFAULT_FORECAST_CONFIG.unplannedWindowDays, 0, 730),
  };
}

export interface AuditParams {
  /** Supply a deterministic id to make the append idempotent across replays. */
  readonly id?: string;
  readonly commitmentId: string | null;
  readonly type: AuditEventType;
  readonly actor: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly correlationId: string;
}

/**
 * Appends one audit event. A failure is thrown, never swallowed: a state change without its audit
 * record must be visible to the caller and in the logs (and retried by the platform).
 */
export async function appendAudit(deps: Deps, params: AuditParams): Promise<void> {
  const event = createAuditEvent({
    id: params.id ?? deps.ids(),
    commitmentId: params.commitmentId,
    type: params.type,
    actor: params.actor,
    at: deps.clock.now(),
    before: params.before,
    after: params.after,
    correlationId: params.correlationId,
  });
  if (!event.ok) {
    deps.logger.error('audit.invalid_event', { type: params.type, code: event.error.code });
    throw event.error;
  }
  await deps.audit.append(event.value);
}

export function toStoredEvaluation(id: string, outcome: EvaluationOutcome): StoredEvaluation {
  const e = outcome.evaluation;
  return {
    id,
    commitmentId: outcome.commitmentId,
    computedAt: e.evaluatedAt,
    forecastP50: e.forecastP50,
    forecastP85: e.forecastP85,
    forecastDate: e.forecastDate,
    slackDays: e.slackDays,
    status: e.status,
    method: e.method,
    inputsHash: e.inputsHash,
    errorCode: e.unknownReason,
    errorDetail: e.unknownDetail,
    snapshotJson: JSON.stringify({
      snapshot: e.snapshot,
      drivers: e.drivers,
      reasonCodes: outcome.reasonCodes,
    }),
  };
}

/**
 * Copies one outbox event to the append-only audit table and clears the outbox. Idempotent
 * (`append` ignores an existing id). A failure is logged and left pending: the change is already
 * committed together with its event, so the next mutation or the daily sweep completes the copy.
 */
async function settleAudit(deps: Deps, commitmentId: string, event: AuditEvent): Promise<boolean> {
  try {
    await redo(deps, commitmentId, event);
    await deps.audit.append(event);
    await deps.commitments.settlePendingAudit(commitmentId, event.id);
    return true;
  } catch {
    deps.logger.error('audit.settle_deferred', { commitmentId, type: event.type });
    return false;
  }
}

/**
 * Re-applies the effect an outbox event describes before the event is copied (ADR 0007). A link
 * change writes its event first and its link row second, so a crash between the two leaves the
 * event as the only record of intent; the effect is idempotent, so redoing it is always safe. An
 * event that cannot be redone throws, stays pending and is reported by the sweep rather than
 * being recorded as something that never happened.
 */
async function redo(deps: Deps, commitmentId: string, event: AuditEvent): Promise<void> {
  if (event.type === 'LINK_ADDED') {
    const link = redoLinkAdded(event);
    if (link === null) throw new PersistenceError('CORRUPT_ROW', 'Unusable pending link event.');
    await deps.links.add(link);
  } else if (event.type === 'LINK_REMOVED') {
    const removal = redoLinkRemoved(event);
    if (removal === null) throw new PersistenceError('CORRUPT_ROW', 'Unusable pending link event.');
    await deps.links.remove(commitmentId, removal.issueId, removal.removedBy, removal.removedAt);
  }
}

/** Completes any unsettled audit event of one commitment. True when nothing is left pending. */
export async function settlePendingFor(deps: Deps, commitmentId: string): Promise<boolean> {
  const pending = await deps.commitments.getPendingAudit(commitmentId);
  return pending === null ? true : settleAudit(deps, commitmentId, pending);
}

/** Daily repair: settle every outbox event a crash or outage left behind. */
export async function flushPendingAudits(
  deps: Deps,
  limit = 200,
): Promise<{ settled: number; failed: number }> {
  let settled = 0;
  let failed = 0;
  for (const p of await deps.commitments.listPendingAudits(limit)) {
    if (await settleAudit(deps, p.commitmentId, p.event)) settled += 1;
    else failed += 1;
  }
  return { settled, failed };
}

export interface ChangeParams {
  readonly commitment: Commitment;
  /** `null` inserts a new commitment; otherwise the version the change was computed from. */
  readonly expectedRowVersion: number | null;
  readonly audit: Omit<AuditParams, 'commitmentId' | 'id'>;
  /**
   * An idempotent write to ANOTHER table that the audit event describes (link rows). It runs after
   * the event is committed to the outbox and before the event is copied, so the event is a redo
   * log: if the effect fails the event stays pending and the next settle completes the effect.
   */
  readonly effect?: () => Promise<void>;
}

/**
 * THE way a commitment row changes. The audit event travels with the row in one atomic statement
 * (outbox, ADR 0006), so a change without its audit event is impossible, a lost compare-and-set
 * writes nothing at all, and a replay cannot add a second logical event (the event id is derived
 * from commitment + resulting version + type).
 */
export async function persistChange(deps: Deps, params: ChangeParams): Promise<CasResult> {
  const { commitment } = params;
  const built = createAuditEvent({
    id: deterministicUuid(
      `audit:${commitment.id}:${String(commitment.rowVersion)}:${params.audit.type}`,
    ),
    commitmentId: commitment.id,
    type: params.audit.type,
    actor: params.audit.actor,
    at: deps.clock.now(),
    before: params.audit.before,
    after: params.audit.after,
    correlationId: params.audit.correlationId,
  });
  if (!built.ok) {
    deps.logger.error('audit.invalid_event', { type: params.audit.type, code: built.error.code });
    throw built.error;
  }
  const event = built.value;

  if (params.expectedRowVersion === null) {
    await deps.commitments.insert(commitment, event);
    await settleAudit(deps, commitment.id, event);
    return 'OK';
  }

  let result = await deps.commitments.update(commitment, params.expectedRowVersion, event);
  if (result === 'AUDIT_PENDING') {
    // A previous change committed but its audit copy never finished: finish it, then retry once.
    await settlePendingFor(deps, commitment.id);
    result = await deps.commitments.update(commitment, params.expectedRowVersion, event);
  }
  if (result === 'AUDIT_PENDING') return 'CONFLICT';
  if (result !== 'OK') return result;
  if (params.effect !== undefined) {
    try {
      await params.effect();
    } catch (cause) {
      // The event is already durable; the next settle redoes the effect (ADR 0007).
      deps.logger.error('audit.effect_deferred', { commitmentId: commitment.id });
      throw cause;
    }
  }
  await settleAudit(deps, commitment.id, event);
  return result;
}
