import type { EvaluationStatus } from '../../domain/forecast/forecast.types';
import { addDays, daysBetween, parseDateOnly } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { count, formatDate, formatShortDate, monthLabel } from './format';
import { riskDisplay } from './status';

/**
 * Promise Delta geometry — Kept's signature visual, computed once on the server so every surface
 * (ledger timeline, detail, risk queue, Jira panel) draws the same picture. Renderer-agnostic:
 * positions are percentages of the track, which UI Kit can express with xcss widths; nothing here
 * needs absolute positioning. Pure: no clock, no I/O.
 */

export type MarkerKind = 'stake' | 'forecast' | 'previous' | 'today' | 'threshold' | 'delivered';

export interface Marker {
  readonly kind: MarkerKind;
  readonly date: DateOnly;
  /** 0-100 along the track. */
  readonly pct: number;
  /** Set when the true position lies beyond the drawn scale and the marker was stopped at an edge. */
  readonly clamped: 'before' | 'after' | null;
}

export interface DeltaBar {
  readonly fromPct: number;
  readonly toPct: number;
  /** ADS icon token of the risk colour (delivered work uses the on-track colour). */
  readonly token: string;
  /** Unplanned: a dashed "no plan yet" line rather than a solid slack bar. */
  readonly dashed: boolean;
}

export interface MonthTick {
  readonly label: string;
  readonly pct: number;
}

export interface Axis {
  readonly start: DateOnly;
  readonly end: DateOnly;
  readonly days: number;
  readonly months: readonly MonthTick[];
}

export interface DeltaInput {
  readonly status: EvaluationStatus;
  readonly dueDate: DateOnly;
  readonly forecastDate: DateOnly | null;
  readonly previousForecastDate: DateOnly | null;
  readonly deliveredOn: DateOnly | null;
  readonly today: DateOnly;
  /** Contractual consequence threshold date, only when the contract states one. */
  readonly thresholdDate: DateOnly | null;
}

export function pctOf(date: DateOnly, axis: Pick<Axis, 'start' | 'days'>): number {
  if (axis.days <= 0) return 50;
  return round((daysBetween(axis.start, date) / axis.days) * 100);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function firstOfMonth(date: DateOnly): DateOnly {
  return `${date.slice(0, 8)}01` as DateOnly;
}

function endOfMonth(date: DateOnly): DateOnly {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const next =
    m === 12 ? `${String(y + 1)}-01-01` : `${String(y)}-${String(m + 1).padStart(2, '0')}-01`;
  const parsed = parseDateOnly(next);
  if (!parsed.ok) throw parsed.error;
  return addDays(parsed.value, -1);
}

function minDate(dates: readonly DateOnly[]): DateOnly {
  return dates.reduce((a, b) => (b < a ? b : a));
}

function maxDate(dates: readonly DateOnly[]): DateOnly {
  return dates.reduce((a, b) => (b > a ? b : a));
}

function monthTicks(start: DateOnly, end: DateOnly, days: number): MonthTick[] {
  const ticks: MonthTick[] = [];
  let cursor = firstOfMonth(start);
  if (cursor < start) cursor = addDays(endOfMonth(cursor), 1);
  let first = true;
  while (cursor <= end) {
    const y = Number(cursor.slice(0, 4));
    const m = Number(cursor.slice(5, 7));
    // The year is printed on the first tick and on every January.
    ticks.push({ label: monthLabel(y, m, first || m === 1), pct: pctOf(cursor, { start, days }) });
    first = false;
    cursor = addDays(endOfMonth(cursor), 1);
  }
  return ticks;
}

/**
 * The shared ledger calendar: from the first of the earliest month to the end of the latest one,
 * covering every date any row draws (and today), so every promise sits on the same axis.
 */
export function ledgerAxis(dates: readonly DateOnly[], today: DateOnly): Axis {
  const all = [...dates, today];
  const start = firstOfMonth(minDate(all));
  const end = endOfMonth(maxDate(all));
  const days = daysBetween(start, end);
  return { start, end, days, months: monthTicks(start, end, days) };
}

/** The detail view's axis: every marker, a margin of 6 days, and never less than 60 days. */
export function detailAxis(dates: readonly DateOnly[]): Axis {
  let start = addDays(minDate(dates), -6);
  let end = addDays(maxDate(dates), 6);
  const span = daysBetween(start, end);
  if (span < 60) {
    const extra = 60 - span;
    start = addDays(start, -Math.floor(extra / 2));
    end = addDays(end, Math.ceil(extra / 2));
  }
  const days = daysBetween(start, end);
  return { start, end, days, months: monthTicks(start, end, days) };
}

export interface DeltaGeometry {
  readonly axis: Axis;
  readonly markers: readonly Marker[];
  readonly bar: DeltaBar | null;
}

/** Where the "forecast-like" marker sits: the delivery, the forecast, or (breached) today. */
function endpoint(input: DeltaInput): { date: DateOnly; kind: MarkerKind } | null {
  if (input.deliveredOn !== null) return { date: input.deliveredOn, kind: 'delivered' };
  if (input.forecastDate !== null && input.status !== 'UNKNOWN')
    return { date: input.forecastDate, kind: 'forecast' };
  if (input.status === 'BREACHED') return { date: input.today, kind: 'forecast' };
  return null;
}

function barFor(
  input: DeltaInput,
  axis: Pick<Axis, 'start' | 'days'>,
  clampPct: (p: number) => number,
): DeltaBar | null {
  const due = clampPct(pctOf(input.dueDate, axis));
  if (input.status === 'UNPLANNED' && input.deliveredOn === null) {
    const today = clampPct(pctOf(input.today, axis));
    return {
      fromPct: Math.min(today, due),
      toPct: Math.max(today, due),
      token: 'color.border.bold',
      dashed: true,
    };
  }
  const end = endpoint(input);
  if (end === null) return null;
  const at = clampPct(pctOf(end.date, axis));
  const token =
    end.kind === 'delivered' ? 'color.icon.success' : riskDisplay(input.status).iconToken;
  return { fromPct: Math.min(due, at), toPct: Math.max(due, at), token, dashed: false };
}

function markersFor(
  input: DeltaInput,
  place: (d: DateOnly) => Omit<Marker, 'kind' | 'date'>,
  withToday: boolean,
): Marker[] {
  const out: Marker[] = [{ kind: 'stake', date: input.dueDate, ...place(input.dueDate) }];
  const end = endpoint(input);
  if (end !== null) out.push({ kind: end.kind, date: end.date, ...place(end.date) });
  if (
    input.previousForecastDate !== null &&
    end?.kind === 'forecast' &&
    input.previousForecastDate !== end.date
  ) {
    out.push({
      kind: 'previous',
      date: input.previousForecastDate,
      ...place(input.previousForecastDate),
    });
  }
  if (withToday) out.push({ kind: 'today', date: input.today, ...place(input.today) });
  if (input.thresholdDate !== null) {
    out.push({ kind: 'threshold', date: input.thresholdDate, ...place(input.thresholdDate) });
  }
  return out;
}

/** One ledger row on the shared calendar. */
export function ledgerRowDelta(input: DeltaInput, axis: Axis): DeltaGeometry {
  const place = (d: DateOnly): Omit<Marker, 'kind' | 'date'> => ({
    pct: Math.min(100, Math.max(0, pctOf(d, axis))),
    clamped: null,
  });
  return {
    axis,
    markers: markersFor({ ...input, thresholdDate: null }, place, true),
    bar: barFor(input, axis, (p) => Math.min(100, Math.max(0, p))),
  };
}

/** The full delta on the detail page. */
export function fullDelta(input: DeltaInput): DeltaGeometry {
  const dates = [input.dueDate, input.today];
  const end = endpoint(input);
  if (end !== null) dates.push(end.date);
  if (input.previousForecastDate !== null) dates.push(input.previousForecastDate);
  if (input.thresholdDate !== null) dates.push(input.thresholdDate);
  const axis = detailAxis(dates);
  const place = (d: DateOnly): Omit<Marker, 'kind' | 'date'> => ({
    pct: pctOf(d, axis),
    clamped: null,
  });
  return { axis, markers: markersFor(input, place, true), bar: barFor(input, axis, (p) => p) };
}

/** Mini delta: fixed 30-day scale either side of the promise; beyond it a marker stops 8% from the edge. */
export const MINI_SCALE_DAYS = 30;
const MINI_EDGE = 8;

export function miniDelta(input: DeltaInput): DeltaGeometry {
  const start = addDays(input.dueDate, -MINI_SCALE_DAYS);
  const axis: Axis = {
    start,
    end: addDays(input.dueDate, MINI_SCALE_DAYS),
    days: 2 * MINI_SCALE_DAYS,
    months: [],
  };
  const place = (d: DateOnly): Omit<Marker, 'kind' | 'date'> => {
    const offset = daysBetween(input.dueDate, d);
    if (offset < -MINI_SCALE_DAYS) return { pct: MINI_EDGE, clamped: 'before' };
    if (offset > MINI_SCALE_DAYS) return { pct: 100 - MINI_EDGE, clamped: 'after' };
    return { pct: round(50 + (offset / MINI_SCALE_DAYS) * (50 - MINI_EDGE)), clamped: null };
  };
  const clampPct = (p: number): number => Math.min(100 - MINI_EDGE, Math.max(MINI_EDGE, p));
  const markers = markersFor(
    { ...input, thresholdDate: null, previousForecastDate: null },
    place,
    false,
  );
  // The bar is re-placed on the markers' compressed scale so it always meets them. Its far end is
  // today for the dashed "no plan yet" line, otherwise the delivery or forecast.
  const scaled = (d: DateOnly): number => place(d).pct;
  const bar = barFor(input, axis, clampPct);
  const due = scaled(input.dueDate);
  const far = bar === null ? null : bar.dashed ? input.today : (endpoint(input)?.date ?? null);
  const fixedBar =
    bar === null || far === null
      ? bar
      : { ...bar, fromPct: Math.min(due, scaled(far)), toPct: Math.max(due, scaled(far)) };
  return { axis, markers, bar: fixedBar };
}

/** "more than 30 days late" -> the date after which the consequence applies. */
export function consequenceThreshold(
  consequence: string | null,
  dueDate: DateOnly,
): { date: DateOnly; label: string } | null {
  if (consequence === null) return null;
  const match = /more than (\d{1,3}) (?:calendar )?days? late/i.exec(consequence);
  if (match?.[1] === undefined) return null;
  const date = addDays(dueDate, Number(match[1]));
  const lead = consequence.split(/\s+if\s+/i)[0]?.trim() ?? '';
  const what =
    lead.length > 0 && lead.length <= 40
      ? lead.charAt(0).toUpperCase() + lead.slice(1)
      : 'Consequence';
  return { date, label: `${what} after ${formatShortDate(date)}` };
}

/** The same facts as the picture, in one sentence: shown beside it and used as its accessible name. */
export function deltaSentence(
  input: DeltaInput & { readonly fulfilledOn?: DateOnly | null },
): string {
  const promised = formatDate(input.dueDate);
  if (input.deliveredOn !== null) {
    const d = daysBetween(input.deliveredOn, input.dueDate);
    const rel =
      d > 0
        ? `${count(d, 'day')} before the contract date`
        : d === 0
          ? 'on the contract date'
          : `${count(-d, 'day')} after the contract date`;
    if (input.fulfilledOn !== undefined && input.fulfilledOn !== null) {
      return `Delivered ${formatDate(input.deliveredOn)} and confirmed by the customer on ${formatDate(input.fulfilledOn)}. The promise was kept, ${rel}.`;
    }
    return `Delivered ${formatDate(input.deliveredOn)}, ${rel}, and waiting for the customer to confirm.`;
  }
  switch (input.status) {
    case 'BREACHED': {
      const late = daysBetween(input.dueDate, input.today);
      return `The promised ${promised} passed ${count(late, 'day')} ago and the work is not delivered.`;
    }
    case 'UNPLANNED':
      return `No Jira work is linked, so there is no forecast for the promised ${promised}.`;
    case 'UNKNOWN':
      return `Kept could not establish a forecast for the promised ${promised}. It is not shown as healthy.`;
    default:
      break;
  }
  if (input.forecastDate === null) return `There is no forecast for the promised ${promised}.`;
  const slack = daysBetween(input.forecastDate, input.dueDate);
  const forecast = formatDate(input.forecastDate);
  if (slack === 0) return `The forecast, ${forecast}, is on the promised date.`;
  return slack < 0
    ? `The forecast, ${forecast}, is ${count(-slack, 'day')} after the promised ${promised}.`
    : `The forecast, ${forecast}, is ${count(slack, 'day')} before the promised ${promised}.`;
}

/** Accessible name of a mini delta: the sentence, plus a note when a marker was stopped at an edge. */
export function miniDeltaName(input: DeltaInput, geometry: DeltaGeometry): string {
  const clamped = geometry.markers.find((m) => m.clamped !== null && m.kind !== 'stake');
  const note =
    clamped === undefined
      ? ''
      : ` The ${clamped.kind === 'delivered' ? 'delivery' : 'forecast'} is more than ${String(MINI_SCALE_DAYS)} days ${clamped.clamped === 'before' ? 'before' : 'after'} the promise, beyond the scale.`;
  return `${deltaSentence(input)}${note}`;
}

// ---------------------------------------------------------------------------------------------
// Labels: two rows, placed from estimated widths, shorter wording before dropping
// ---------------------------------------------------------------------------------------------

export interface LabelCandidate {
  readonly id: string;
  readonly pct: number;
  readonly row: 'above' | 'below';
  /** Longest wording first; each later entry is a shorter fallback. */
  readonly variants: readonly string[];
  /** Higher keeps its place when two collide. */
  readonly priority: number;
}

export interface PlacedLabel {
  readonly id: string;
  readonly text: string;
  /** Left edge and width as percentages of the track. */
  readonly leftPct: number;
  readonly widthPct: number;
}

export interface LabelRows {
  readonly above: readonly PlacedLabel[];
  readonly below: readonly PlacedLabel[];
  /** Ids that did not fit at this width, even in their shortest wording. */
  readonly dropped: readonly string[];
  /**
   * The full wording of each dropped label, in the same order, so the page can say in text what
   * the picture could not label. A fact is never lost because a label did not fit.
   */
  readonly droppedText: readonly string[];
}

/** Average advance of 12 px body text (Atlassian Sans and Inter are close at this size). */
const CHAR_PX = 6.4;
const GAP_PX = 8;

export function estimateWidthPx(text: string): number {
  return Math.ceil(text.length * CHAR_PX) + 4;
}

/**
 * One greedy pass: highest priority first, each label in the first wording (from `startAt`) and
 * row where it fits without touching a neighbour.
 */
function placePass(
  candidates: readonly LabelCandidate[],
  widthPx: number,
  startAt: number,
): LabelRows {
  const placed: { above: PlacedLabel[]; below: PlacedLabel[] } = { above: [], below: [] };
  const dropped: LabelCandidate[] = [];
  const order = [...candidates].sort((a, b) => b.priority - a.priority || a.pct - b.pct);
  const overlaps = (row: PlacedLabel[], left: number, right: number): boolean =>
    row.some((p) => {
      const pl = (p.leftPct / 100) * widthPx;
      const pr = pl + (p.widthPct / 100) * widthPx;
      return left < pr + GAP_PX && right + GAP_PX > pl;
    });
  for (const c of order) {
    let done = false;
    const rows: ('above' | 'below')[] = c.row === 'above' ? ['above', 'below'] : ['below', 'above'];
    const wordings = c.variants.slice(Math.min(startAt, c.variants.length - 1));
    for (const rowName of rows) {
      for (const text of wordings) {
        const w = estimateWidthPx(text);
        if (w > widthPx) continue;
        const centre = (c.pct / 100) * widthPx;
        const left = Math.min(Math.max(0, centre - w / 2), widthPx - w);
        const row = placed[rowName];
        if (!overlaps(row, left, left + w)) {
          row.push({
            id: c.id,
            text,
            leftPct: round((left / widthPx) * 100),
            widthPct: round((w / widthPx) * 100),
          });
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) dropped.push(c);
  }
  const byLeft = (a: PlacedLabel, b: PlacedLabel): number => a.leftPct - b.leftPct;
  return {
    above: placed.above.sort(byLeft),
    below: placed.below.sort(byLeft),
    dropped: dropped.map((c) => c.id),
    droppedText: dropped.map((c) => c.variants[0] ?? c.id),
  };
}

/**
 * Places the labels in two rows. Wording is shortened before anything is dropped: if the full
 * wordings leave a label without room, every label is retried one wording shorter, and so on,
 * and the arrangement that drops the fewest labels wins (the fullest wording among ties).
 */
export function placeLabels(candidates: readonly LabelCandidate[], widthPx: number): LabelRows {
  const levels = Math.max(1, ...candidates.map((c) => c.variants.length));
  let best = placePass(candidates, widthPx, 0);
  for (let level = 1; level < levels && best.dropped.length > 0; level += 1) {
    const next = placePass(candidates, widthPx, level);
    if (next.dropped.length < best.dropped.length) best = next;
  }
  return best;
}

/** The label candidates of the full delta, in the design's wording. */
export function fullDeltaLabels(
  input: DeltaInput,
  geometry: DeltaGeometry,
  thresholdLabel: string | null,
  todayNote: string,
): LabelCandidate[] {
  const out: LabelCandidate[] = [];
  for (const m of geometry.markers) {
    switch (m.kind) {
      case 'stake':
        out.push({
          id: 'stake',
          pct: m.pct,
          row: 'above',
          priority: 5,
          variants: [
            `Promised ${formatDate(m.date)}`,
            `Promised ${formatShortDate(m.date)}`,
            formatShortDate(m.date),
          ],
        });
        break;
      case 'forecast':
        if (input.status === 'BREACHED' && input.forecastDate === null) break;
        out.push({
          id: 'forecast',
          pct: m.pct,
          row: 'below',
          priority: 4,
          variants: [
            `Forecast ${formatDate(m.date)}`,
            `Forecast ${formatShortDate(m.date)}`,
            formatShortDate(m.date),
          ],
        });
        break;
      case 'delivered':
        out.push({
          id: 'delivered',
          pct: m.pct,
          row: 'below',
          priority: 4,
          variants: [
            `Delivered ${formatDate(m.date)}`,
            `Delivered ${formatShortDate(m.date)}`,
            formatShortDate(m.date),
          ],
        });
        break;
      case 'previous':
        out.push({
          id: 'previous',
          pct: m.pct,
          row: 'below',
          priority: 2,
          variants: [
            `Previous forecast ${formatShortDate(m.date)}`,
            `Previous ${formatShortDate(m.date)}`,
            `Was ${formatShortDate(m.date)}`,
          ],
        });
        break;
      case 'today':
        out.push({
          id: 'today',
          pct: m.pct,
          row: 'below',
          priority: 1,
          variants: [
            `Today ${formatShortDate(m.date)}${todayNote}`,
            `Today ${formatShortDate(m.date)}`,
            'Today',
          ],
        });
        break;
      case 'threshold':
        if (thresholdLabel !== null) {
          out.push({
            id: 'threshold',
            pct: m.pct,
            row: 'above',
            priority: 3,
            variants: [
              thresholdLabel,
              `Consequence ${formatShortDate(m.date)}`,
              `After ${formatShortDate(m.date)}`,
            ],
          });
        }
        break;
    }
  }
  return out;
}

/**
 * Track widths (px) at which label rows are pre-computed, one per layout band. Each is the
 * smallest track the band can have on the detail page (page and card padding taken off the
 * viewport, rail beside the main column from 64rem), so a label that fits here fits everywhere
 * in the band:
 *   narrow  < 48rem   320 px viewport is the floor
 *   medium  48-64rem  768 px viewport, rail stacked below
 *   wide    64-90rem  1024 px viewport, rail beside the main column
 *   xwide   >= 90rem  1440 px viewport
 */
export const LABEL_WIDTHS = { narrow: 250, medium: 430, wide: 600, xwide: 740 } as const;
export type LabelWidth = keyof typeof LABEL_WIDTHS;

export function labelLayouts(
  candidates: readonly LabelCandidate[],
): Readonly<Record<LabelWidth, LabelRows>> {
  return {
    narrow: placeLabels(candidates, LABEL_WIDTHS.narrow),
    medium: placeLabels(candidates, LABEL_WIDTHS.medium),
    wide: placeLabels(candidates, LABEL_WIDTHS.wide),
    xwide: placeLabels(candidates, LABEL_WIDTHS.xwide),
  };
}
