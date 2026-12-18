import { daysBetween } from '../shared/dates';
import type { DateOnly, IsoInstant } from '../shared/dates';
import type { EvaluationStatus } from './forecast.types';

/**
 * FORECAST DRIFT: how the stored forecast moved over time. Pure analysis of evaluations that were
 * actually stored, so it can only say what the records say: no history is ever invented, repeated
 * evaluations with an unchanged date are not "changes", and a delivery is never a forecast.
 */

export interface DriftPoint {
  readonly at: IsoInstant;
  readonly forecastDate: DateOnly | null;
  readonly status: EvaluationStatus;
  /** The forecast was only clamped to "today" because the planned dates had already passed. */
  readonly clamped: boolean;
}

export interface DriftChange {
  readonly at: IsoInstant;
  readonly from: DateOnly;
  readonly to: DateOnly;
  /** `to - from` in days (positive = later). */
  readonly days: number;
  /** REVISED: the plan moved. OVERDUE_SLIDE: the plan's dates passed and the forecast follows today. */
  readonly kind: 'REVISED' | 'OVERDUE_SLIDE';
}

export interface DriftRiskChange {
  readonly at: IsoInstant;
  readonly from: EvaluationStatus;
  readonly to: EvaluationStatus;
}

export type DriftState = 'NO_HISTORY' | 'BASELINE_ONLY' | 'TRACKED';

export interface ForecastDrift {
  readonly state: DriftState;
  /** Every stored evaluation given. Most are not changes: one is stored whenever inputs differ. */
  readonly evaluationRuns: number;
  /** The evaluations that carried a forecast date (not delivered, not unknown). */
  readonly forecastRuns: number;
  /** The earliest stored forecast: the baseline. It is not the contract signing date. */
  readonly baseline: DriftPoint | null;
  readonly latest: DriftPoint | null;
  /** Meaningful forecast-date changes (kind REVISED only). */
  readonly revisions: number;
  readonly slides: number;
  /** Latest forecast minus baseline, in days; null with fewer than two forecasts. */
  readonly netDays: number | null;
  /** Cumulative movement of REVISED changes, later and earlier, as positive numbers. */
  readonly forwardDays: number;
  readonly backwardDays: number;
  readonly changes: readonly DriftChange[];
  readonly riskChanges: readonly DriftRiskChange[];
  readonly latestEvaluatedAt: IsoInstant | null;
}

/** Only these evaluations carry a forecast; DELIVERED holds the delivery date, UNKNOWN has none. */
const FORECAST_STATUSES: readonly EvaluationStatus[] = ['ON_TRACK', 'WATCH', 'AT_RISK', 'BREACHED'];

function hasForecast(p: DriftPoint): p is DriftPoint & { forecastDate: DateOnly } {
  return p.forecastDate !== null && FORECAST_STATUSES.includes(p.status);
}

export function analyseDrift(points: readonly DriftPoint[]): ForecastDrift {
  const ordered = [...points].sort((a, b) => a.at.localeCompare(b.at));
  const forecasts = ordered.filter(hasForecast);

  const changes: DriftChange[] = [];
  for (let i = 1; i < forecasts.length; i += 1) {
    const prev = forecasts[i - 1];
    const cur = forecasts[i];
    if (prev === undefined || cur === undefined || prev.forecastDate === cur.forecastDate) continue;
    changes.push({
      at: cur.at,
      from: prev.forecastDate,
      to: cur.forecastDate,
      days: daysBetween(prev.forecastDate, cur.forecastDate),
      kind: cur.clamped ? 'OVERDUE_SLIDE' : 'REVISED',
    });
  }

  const riskChanges: DriftRiskChange[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    if (prev !== undefined && cur !== undefined && prev.status !== cur.status) {
      riskChanges.push({ at: cur.at, from: prev.status, to: cur.status });
    }
  }

  const baseline = forecasts[0] ?? null;
  const latest = forecasts.at(-1) ?? null;
  const revised = changes.filter((c) => c.kind === 'REVISED');
  return {
    state: baseline === null ? 'NO_HISTORY' : forecasts.length === 1 ? 'BASELINE_ONLY' : 'TRACKED',
    evaluationRuns: ordered.length,
    forecastRuns: forecasts.length,
    baseline,
    latest,
    revisions: revised.length,
    slides: changes.length - revised.length,
    netDays:
      baseline === null || latest === null || forecasts.length < 2
        ? null
        : daysBetween(baseline.forecastDate, latest.forecastDate),
    forwardDays: revised.filter((c) => c.days > 0).reduce((sum, c) => sum + c.days, 0),
    backwardDays: revised.filter((c) => c.days < 0).reduce((sum, c) => sum - c.days, 0),
    changes,
    riskChanges,
    latestEvaluatedAt: ordered.at(-1)?.at ?? null,
  };
}
