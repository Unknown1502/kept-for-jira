import { createAuditEvent } from '../domain/audit/audit-event';
import type { AuditEventType } from '../domain/audit/audit-event';
import { DEFAULT_FORECAST_CONFIG } from '../domain/forecast/forecast.types';
import type { ForecastConfig } from '../domain/forecast/forecast.types';
import type { StoredEvaluation } from './ports';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import { forbidden } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';

export const SETTING_KEYS = {
  riskMarginDays: 'risk_margin_days',
  unplannedWindowDays: 'unplanned_window_days',
} as const;

/** Fails closed: any error resolving group membership means "not an editor". */
export async function isEditor(deps: Deps, caller: Caller): Promise<boolean> {
  try {
    return await deps.authorizer.isEditor(caller.accountId);
  } catch {
    deps.logger.error('authz.editor_check_failed', { accountId: caller.accountId });
    return false;
  }
}

export async function requireEditor(deps: Deps, caller: Caller): Promise<Result<null>> {
  return (await isEditor(deps, caller))
    ? ok(null)
    : err(forbidden('Only Commitment Editors can perform this action.'));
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
