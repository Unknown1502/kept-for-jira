import { isOpenLifecycleState } from '../domain/commitments/commitment.entity';
import { evaluate } from '../domain/forecast/evaluation-outcome';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import type { DeliveryFacts } from '../domain/forecast/forecast.types';
import { notFound, validationError } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { evaluationDay, readDemoClock } from './demo-clock';
import type { Caller, Deps } from './ports';
import { recomputeCommitment } from './recompute';
import type { RecomputeResult } from './recompute';
import { loadForecastConfig, requireEditor } from './support';

/** Safe projection of an evaluation: no ARR, no free text, nothing the entity merely carries. */
export interface EvaluationPreview {
  readonly status: EvaluationOutcome['newStatus'];
  readonly previousStatus: EvaluationOutcome['previousStatus'];
  readonly statusChanged: boolean;
  readonly dueDate: EvaluationOutcome['dueDate'];
  readonly forecastDate: EvaluationOutcome['forecastDate'];
  readonly slackDays: number | null;
  readonly riskClassification: EvaluationOutcome['riskClassification'];
  readonly reasonCodes: readonly string[];
  readonly explanation: string;
  readonly requiredNextAction: EvaluationOutcome['requiredNextAction'];
  readonly evaluatedAt: EvaluationOutcome['evaluatedAt'];
}

function toPreview(o: EvaluationOutcome): EvaluationPreview {
  return {
    status: o.newStatus,
    previousStatus: o.previousStatus,
    statusChanged: o.statusChanged,
    dueDate: o.dueDate,
    forecastDate: o.forecastDate,
    slackDays: o.slackDays,
    riskClassification: o.riskClassification,
    reasonCodes: o.reasonCodes,
    explanation: o.explanation,
    requiredNextAction: o.requiredNextAction,
    evaluatedAt: o.evaluatedAt,
  };
}

async function readFactsSafely(deps: Deps, id: string): Promise<DeliveryFacts> {
  const links = await deps.links.listActive(id);
  try {
    return await deps.facts.read(links);
  } catch {
    deps.logger.error('preview.facts_failed', { commitmentId: id });
    return {
      outcome: 'UNAVAILABLE',
      fetchedAt: deps.clock.now(),
      reason: 'FETCH_FAILED',
      detail: 'Jira delivery facts could not be read.',
    };
  }
}

/**
 * "What would the evaluation say right now?" Strictly read-only: nothing is stored, no owner is
 * notified, no lifecycle moves. It runs the same `evaluate()` as the real pipeline.
 */
export async function previewEvaluation(
  deps: Deps,
  caller: Caller,
  id: string,
): Promise<Result<EvaluationPreview>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  if (!isOpenLifecycleState(commitment.lifecycleState)) {
    return err(validationError('lifecycleState', 'Only an active commitment can be evaluated.'));
  }
  const [facts, config, latest, demo] = await Promise.all([
    readFactsSafely(deps, id),
    loadForecastConfig(deps),
    deps.evaluations.latest(id),
    readDemoClock(deps),
  ]);
  const evaluated = evaluate({
    commitment,
    facts,
    clock: { today: evaluationDay(deps, commitment, demo), now: deps.clock.now() },
    config,
    previousStatus: latest?.status ?? 'UNKNOWN',
    previousForecastDate: latest?.forecastDate ?? null,
  });
  return evaluated.ok ? ok(toPreview(evaluated.value)) : evaluated;
}

export interface ReevaluationResult {
  readonly kind: RecomputeResult['kind'];
  readonly preview: EvaluationPreview | null;
  readonly lifecycleChanged: boolean;
}

/** Editor-triggered re-evaluation through the one idempotent pipeline (same as the daily sweep). */
export async function reevaluateCommitment(
  deps: Deps,
  caller: Caller,
  id: string,
): Promise<Result<ReevaluationResult>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const result = await recomputeCommitment(deps, {
    commitmentId: id,
    trigger: 'manual_reevaluate',
    correlationId: deps.ids(),
  });
  if (!result.ok) return result;
  return result.value.kind === 'SKIPPED'
    ? ok({ kind: 'SKIPPED', preview: null, lifecycleChanged: false })
    : ok({
        kind: 'EVALUATED',
        preview: toPreview(result.value.outcome),
        lifecycleChanged: result.value.lifecycleChanged,
      });
}
