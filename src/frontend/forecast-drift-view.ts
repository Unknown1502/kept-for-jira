import type { ForecastDriftView } from '../application/forecast-drift';
import { formatDate } from '../application/presentation/format';
import { daysBetween } from '../domain/shared/dates';
import type { DateOnly } from '../domain/shared/dates';

export const DRIFT_NOTE =
  'Built only from evaluations Kept actually stored. The earliest stored forecast is the baseline, not the contract signing date. Evaluation runs are not counted as changes.';

export interface TrendPoint {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

export interface TrendGeometry {
  readonly width: number;
  readonly height: number;
  readonly points: readonly TrendPoint[];
  /** y of the contract date line, or null when it is outside the drawn range. */
  readonly contractY: number | null;
  readonly top: { readonly y: number; readonly label: string };
  readonly bottom: { readonly y: number; readonly label: string };
  readonly firstEvaluated: string;
  readonly lastEvaluated: string;
}

const PAD = { left: 64, right: 12, top: 14, bottom: 22 } as const;

/**
 * Pure picture geometry for the trend. Evaluations are spaced evenly (they are runs, not a
 * calendar), the vertical axis is the forecast date and the contract date is always inside the
 * range so the reader sees promise versus forecast. Fewer than two points draws nothing.
 */
export function trendGeometry(
  v: Pick<ForecastDriftView, 'series' | 'contractDate'>,
  width = 560,
  height = 160,
): TrendGeometry | null {
  const s = v.series;
  const first = s[0];
  const last = s.at(-1);
  if (s.length < 2 || first === undefined || last === undefined) return null;
  const dates: DateOnly[] = [...s.map((p) => p.forecastDate), v.contractDate];
  const sorted = [...dates].sort();
  const lo = sorted[0] as DateOnly;
  const hi = sorted.at(-1) as DateOnly;
  const span = Math.max(1, daysBetween(lo, hi));
  const innerW = width - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  // Later dates are drawn higher: a forecast slipping later climbs away from the contract line.
  const yOf = (d: DateOnly): number => PAD.top + innerH - (daysBetween(lo, d) / span) * innerH;
  const xOf = (i: number): number => PAD.left + (innerW * i) / (s.length - 1);
  return {
    width,
    height,
    points: s.map((p, i) => ({
      x: xOf(i),
      y: yOf(p.forecastDate),
      label: `${formatDate(p.evaluatedOn)}: forecast ${formatDate(p.forecastDate)}`,
    })),
    contractY: yOf(v.contractDate),
    top: { y: yOf(hi), label: formatDate(hi) },
    bottom: { y: yOf(lo), label: formatDate(lo) },
    firstEvaluated: formatDate(first.evaluatedOn),
    lastEvaluated: formatDate(last.evaluatedOn),
  };
}

const dayWord = (n: number): string => `${String(n)} ${n === 1 ? 'day' : 'days'}`;

export function changeText(c: ForecastDriftView['changes'][number]): string {
  const dir = c.days > 0 ? 'later' : 'earlier';
  const how =
    c.kind === 'OVERDUE_SLIDE'
      ? `moved ${dir} by ${dayWord(Math.abs(c.days))} because planned dates passed and the forecast follows today`
      : `revised ${dir} by ${dayWord(Math.abs(c.days))}`;
  return `${formatDate(c.atDay)}: ${how} (${formatDate(c.from)} → ${formatDate(c.to)})`;
}

export function riskChangeText(c: ForecastDriftView['riskChanges'][number]): string {
  return `${formatDate(c.atDay)}: ${c.fromLabel} → ${c.toLabel}`;
}

export interface DriftTone {
  readonly tone: 'ok' | 'attention' | 'unknown';
  readonly label: string;
}

/** Words first: the tone only reinforces them. */
export function driftTone(v: Pick<ForecastDriftView, 'state' | 'netDays'>): DriftTone {
  if (v.state !== 'TRACKED') return { tone: 'unknown', label: 'Not enough history' };
  if (v.netDays === null || v.netDays === 0) return { tone: 'ok', label: 'No net drift' };
  return v.netDays > 0
    ? { tone: 'attention', label: `Drifted ${dayWord(v.netDays)} later` }
    : { tone: 'ok', label: `Pulled in ${dayWord(-v.netDays)}` };
}

/** Stats shown beside the picture; each separates a different thing that is easy to conflate. */
export function driftStats(v: ForecastDriftView): readonly { label: string; value: string }[] {
  return [
    { label: 'Evaluation runs', value: String(v.evaluationRuns) },
    { label: 'Forecast revisions', value: String(v.revisions) },
    { label: 'Risk-state changes', value: String(v.riskChanges.length) },
    ...(v.slides > 0 ? [{ label: 'Follows-today moves', value: String(v.slides) }] : []),
  ];
}
