import { analyseDrift } from '../domain/forecast/forecast-drift';
import type { DriftPoint, ForecastDrift } from '../domain/forecast/forecast-drift';
import type { EvaluationStatus } from '../domain/forecast/forecast.types';
import type { DateOnly } from '../domain/shared/dates';
import { notFound } from '../domain/shared/domain-error';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getDisplaySettings } from './display-settings';
import type { Caller, Deps, StoredEvaluation } from './ports';
import { formatDate } from './presentation/format';
import { dayOf } from './presentation/portfolio';
import { riskDisplay } from './presentation/status';

/** The most recent stored evaluations read. A full page means older ones may exist. */
export const DRIFT_HISTORY_LIMIT = 200;
const CHART_POINTS = 60;

export interface DriftChangeView {
  readonly atDay: DateOnly;
  readonly from: DateOnly;
  readonly to: DateOnly;
  readonly days: number;
  readonly kind: 'REVISED' | 'OVERDUE_SLIDE';
}

export interface DriftRiskChangeView {
  readonly atDay: DateOnly;
  readonly from: EvaluationStatus;
  readonly to: EvaluationStatus;
  readonly fromLabel: string;
  readonly toLabel: string;
}

export interface ForecastDriftView {
  readonly commitmentId: string;
  readonly state: ForecastDrift['state'];
  /** The whole story in one sentence (also the chart's text alternative). */
  readonly sentence: string;
  readonly contractDate: DateOnly;
  readonly evaluationRuns: number;
  readonly forecastRuns: number;
  readonly revisions: number;
  readonly slides: number;
  readonly netDays: number | null;
  readonly forwardDays: number;
  readonly backwardDays: number;
  readonly baseline: { readonly evaluatedOn: DateOnly; readonly forecastDate: DateOnly } | null;
  readonly latest: { readonly evaluatedOn: DateOnly; readonly forecastDate: DateOnly } | null;
  readonly changes: readonly DriftChangeView[];
  readonly riskChanges: readonly DriftRiskChangeView[];
  /** Forecast-bearing evaluations, oldest first, for the trend picture (capped). */
  readonly series: readonly { readonly evaluatedOn: DateOnly; readonly forecastDate: DateOnly }[];
  /** More evaluations than were read exist, so the baseline is the earliest one that was read. */
  readonly truncated: boolean;
}

function clampedOf(e: StoredEvaluation): boolean {
  try {
    const snapshot: unknown = JSON.parse(e.snapshotJson);
    return (
      typeof snapshot === 'object' &&
      snapshot !== null &&
      (snapshot as Record<string, unknown>)['explicitDatesInPast'] === true
    );
  } catch {
    return false;
  }
}

/** The drift points of stored evaluations. Shared with the Promise Protection Center. */
export function driftPointsOf(stored: readonly StoredEvaluation[]): DriftPoint[] {
  return stored.map((e) => ({
    at: e.computedAt,
    forecastDate: e.forecastDate,
    status: e.status,
    clamped: clampedOf(e),
  }));
}

const times = (n: number): string => (n === 1 ? 'once' : `${String(n)} times`);
const days = (n: number): string => `${String(n)} ${n === 1 ? 'day' : 'days'}`;

function sentenceOf(
  d: ForecastDrift,
  evaluatedOn: (at: DriftPoint['at']) => DateOnly,
  truncated: boolean,
): string {
  if (d.state === 'NO_HISTORY') return 'Insufficient forecast history.';
  const base = d.baseline;
  if (base === null) return 'Insufficient forecast history.';
  if (d.state === 'BASELINE_ONLY') {
    return `Only one forecast has been stored so far: ${formatDate(base.forecastDate as DateOnly)}, evaluated ${formatDate(evaluatedOn(base.at))}. Revisions will appear here as it changes.`;
  }
  const since = truncated ? 'in the stored history' : 'since the first stored forecast';
  const head =
    d.revisions === 0
      ? `Forecast not revised ${since}`
      : `Forecast revised ${times(d.revisions)} ${since}`;
  const slide =
    d.slides === 0
      ? ''
      : `, and moved ${times(d.slides)} because its planned dates passed and it follows today`;
  const net =
    d.netDays === null || d.netDays === 0
      ? 'The current forecast matches that baseline.'
      : `The current forecast is ${days(Math.abs(d.netDays))} ${d.netDays > 0 ? 'later' : 'earlier'} than that baseline.`;
  const cap = truncated
    ? ` Only the latest ${String(DRIFT_HISTORY_LIMIT)} evaluations are available, so the baseline is the earliest of those.`
    : '';
  return `${head}${slide}. ${net}${cap}`;
}

/**
 * READ ONLY. How the stored forecast of one commitment moved. It only reads evaluations that were
 * actually stored; with too little history it says so rather than inventing any. Evaluation runs,
 * forecast-date changes and risk-state changes are reported separately. Carries no ARR.
 */
export async function getForecastDrift(
  deps: Deps,
  _caller: Caller,
  id: string,
): Promise<Result<ForecastDriftView>> {
  const commitment = await deps.commitments.getById(id);
  if (commitment === null) return err(notFound('Commitment'));
  const [stored, display] = await Promise.all([
    deps.evaluations.history(commitment.id, DRIFT_HISTORY_LIMIT),
    getDisplaySettings(deps),
  ]);
  const tz = display.timeZone;
  const evaluatedOn = (at: DriftPoint['at']): DateOnly => dayOf(at, tz);
  const points = driftPointsOf(stored);
  const drift = analyseDrift(points);
  const truncated = stored.length >= DRIFT_HISTORY_LIMIT;
  const marker = (
    p: DriftPoint | null,
  ): { evaluatedOn: DateOnly; forecastDate: DateOnly } | null => {
    const forecastDate = p?.forecastDate ?? null;
    return p === null || forecastDate === null
      ? null
      : { evaluatedOn: evaluatedOn(p.at), forecastDate };
  };
  const series = points
    .filter(
      (p): p is DriftPoint & { forecastDate: DateOnly } =>
        p.forecastDate !== null && ['ON_TRACK', 'WATCH', 'AT_RISK', 'BREACHED'].includes(p.status),
    )
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-CHART_POINTS)
    .map((p) => ({ evaluatedOn: evaluatedOn(p.at), forecastDate: p.forecastDate }));

  return ok({
    commitmentId: commitment.id,
    state: drift.state,
    sentence: sentenceOf(drift, evaluatedOn, truncated && drift.state === 'TRACKED'),
    contractDate: commitment.dueDate,
    evaluationRuns: drift.evaluationRuns,
    forecastRuns: drift.forecastRuns,
    revisions: drift.revisions,
    slides: drift.slides,
    netDays: drift.netDays,
    forwardDays: drift.forwardDays,
    backwardDays: drift.backwardDays,
    baseline: marker(drift.baseline),
    latest: marker(drift.latest),
    changes: drift.changes.map((c) => ({
      atDay: evaluatedOn(c.at),
      from: c.from,
      to: c.to,
      days: c.days,
      kind: c.kind,
    })),
    riskChanges: drift.riskChanges.map((r) => ({
      atDay: evaluatedOn(r.at),
      from: r.from,
      to: r.to,
      fromLabel: riskDisplay(r.from).label,
      toLabel: riskDisplay(r.to).label,
    })),
    series,
    truncated,
  });
}
