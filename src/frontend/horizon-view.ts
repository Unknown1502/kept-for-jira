/**
 * Pure helpers for the Horizon Matrix (the ledger's rows) and its Proof Inspector. Nothing here
 * decides a status, a date or a slack: those come from the server's read models. This only words
 * the four state dimensions, places the slack pill and picks the selected row.
 */
import type { DeltaGeometry } from '../application/presentation/delta';
import type { JiraChip, LedgerRow } from '../application/presentation/ledger-view';
import type { LifecycleDisplay, RiskDisplay } from '../application/presentation/status';

/** The four state dimensions. They are never merged into one badge. */
export type DimensionKey = 'risk' | 'lifecycle' | 'acceptance' | 'jira';

export interface DimensionChip {
  readonly key: DimensionKey;
  readonly label: string;
  readonly value: string;
}

/** Jira's own words for each linked issue, at most two, then "+N more". */
export function jiraChipValue(jira: readonly JiraChip[]): string {
  if (jira.length === 0) return 'Unlinked';
  const shown = jira
    .slice(0, 2)
    .map((j) => (j.status === null ? j.key : `${j.key} (${j.status})`))
    .join(', ');
  return jira.length > 2 ? `${shown} +${String(jira.length - 2)} more` : shown;
}

/** What every screen has for a promise: the four dimensions' sources, however each screen loaded them. */
export interface DimensionSource {
  readonly risk: RiskDisplay | null;
  readonly lifecycle: LifecycleDisplay;
  readonly acceptance: string;
  readonly jira: readonly JiraChip[];
}

/** Forecast risk exists only while Active; every other lifecycle says why there is none. */
export function riskChipValue(src: Pick<DimensionSource, 'risk' | 'lifecycle'>): string {
  if (src.risk !== null) return src.risk.label;
  switch (src.lifecycle.state) {
    case 'DRAFT':
      return 'Not evaluated';
    case 'WAIVED':
      return 'Not tracked';
    default:
      return 'Not forecast';
  }
}

export function dimensionChips(src: DimensionSource): DimensionChip[] {
  return [
    { key: 'risk', label: 'Forecast risk', value: riskChipValue(src) },
    { key: 'lifecycle', label: 'Lifecycle', value: src.lifecycle.label },
    { key: 'acceptance', label: 'Customer acceptance', value: src.acceptance },
    { key: 'jira', label: 'Jira', value: jiraChipValue(src.jira) },
  ];
}

/**
 * The slack pill's text, in the server's words: "+16 days slack", "−12 days late", "6 days past
 * due", or "Unplanned · No linked work". Nothing is recomputed: the figure is the engine's slack.
 */
export function pillText(row: LedgerRow): string | null {
  if (row.slack === null) return null;
  if (row.risk?.status === 'UNPLANNED') return 'Unplanned · No linked work';
  const { figure, tone } = row.slack;
  if (tone === 'danger') return figure; // "6 days past due"
  if (figure.startsWith('−') || figure.startsWith('-')) return `${figure} late`;
  if (figure.startsWith('+')) return `${figure} slack`;
  return figure;
}

/** The pill is this wide (a share of the track) and sits over the middle of the bar. */
export const PILL_WIDTH_PCT = 36;
/** Longer wording (the Unplanned pill) gets more room so it does not wrap. */
export const PILL_WIDE_PCT = 56;
const LONG_PILL = 18;

export function pillLayout(
  g: DeltaGeometry | null,
  text: string | null = null,
): { leftPct: number; widthPct: number } {
  const width = text !== null && text.length > LONG_PILL ? PILL_WIDE_PCT : PILL_WIDTH_PCT;
  const bar = g?.bar ?? null;
  const mid = bar === null ? 50 : (bar.fromPct + bar.toPct) / 2;
  const left = Math.min(100 - width, Math.max(0, mid - width / 2));
  return { leftPct: Math.round(left * 100) / 100, widthPct: width };
}

/** The selected row if it is still on the page, otherwise the first (most urgent) row. */
export function selectedRow(
  rows: readonly LedgerRow[],
  selectedId: string | null,
): LedgerRow | null {
  return rows.find((r) => r.id === selectedId) ?? rows[0] ?? null;
}

/** What a row says to a screen reader: the commitment, then each state dimension by name. */
export function rowName(row: LedgerRow): string {
  return `${row.reference} ${row.customerName}, ${row.title}`;
}

/** The what-if's quick shifts, in days. "Reset" clears the preview and is not a shift. */
export const QUICK_SHIFTS: readonly number[] = [7, 14, 28];

export interface EvidenceLines {
  readonly contract: string;
  readonly forecast: string;
  /** "Version 4.2 · Jan 15", "Due date PLAT-13 · Feb 5", or null. */
  readonly forecastSource: string | null;
  readonly slack: string;
  /** "Contract date − Forecast date = +16 days slack", only while a forecast exists to subtract. */
  readonly formula: string | null;
}

const FORMULA_STATUSES: ReadonlySet<string> = new Set(['ON_TRACK', 'WATCH', 'AT_RISK']);

/**
 * The deterministic date evidence for the Proof Inspector, worded from the row. The formula is
 * shown only when the engine produced a forecast to subtract; it is the engine's slack, restated,
 * never recomputed here.
 */
export function evidenceLines(row: LedgerRow): EvidenceLines {
  const slack = row.slack?.figure ?? 'No slack';
  const hasForecast = row.risk !== null && FORMULA_STATUSES.has(row.risk.status);
  return {
    contract: row.promised.date,
    forecast: row.forecast.date,
    forecastSource: row.forecast.source,
    slack,
    formula: hasForecast
      ? `Contract date − Forecast date = ${row.slack?.figure ?? slack} slack`
      : null,
  };
}

// ---- Date labels above the markers ("Forecast Date / Jan 15, 2027") -------------------------------------

/** Each marker label is this wide (a share of the track). */
export const LABEL_WIDTH_PCT = 34;

export type MarkerLabelPiece =
  | { readonly kind: 'space'; readonly key: string; readonly widthPct: number }
  | {
      readonly kind: 'label';
      readonly key: string;
      readonly widthPct: number;
      readonly align: 'left' | 'right';
      readonly title: string;
      readonly date: string;
    };

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The two date labels a row shows: the earlier marker's label ends at its marker (right-aligned),
 * the later marker's label starts at its marker (left-aligned), so on a track the forecast and the
 * contract date never cover each other. The dates are the row's own words (never reformatted). A
 * label that would run past an edge is moved inside; if the two still overlap, the later one goes
 * on a second line. Returns lines of pieces to draw left to right.
 */
export function markerLabelLines(row: LedgerRow): MarkerLabelPiece[][] {
  const g = row.timeline;
  if (g === null) return [];
  const stake = g.markers.find((m) => m.kind === 'stake');
  const end = g.markers.find((m) => m.kind === 'forecast' || m.kind === 'delivered');
  if (stake === undefined) return [];
  const items: { pct: number; title: string; date: string }[] = [
    { pct: stake.pct, title: 'Contract Date', date: row.promised.date },
  ];
  if (end !== undefined) {
    items.push({
      pct: end.pct,
      title: end.kind === 'delivered' ? 'Delivered' : 'Forecast Date',
      date: row.forecast.date,
    });
  }
  items.sort((a, b) => a.pct - b.pct);
  const W = LABEL_WIDTH_PCT;
  const placed = items.map((it, i) => {
    const earliest = i === 0 && items.length > 1;
    const left = earliest ? it.pct - W : it.pct;
    return {
      ...it,
      align: earliest ? ('right' as const) : ('left' as const),
      left: Math.min(100 - W, Math.max(0, left)),
    };
  });
  const lines: (typeof placed)[] = [];
  for (const p of placed) {
    const last = lines.at(-1);
    const prev = last?.at(-1);
    if (last !== undefined && prev !== undefined && p.left < prev.left + W) lines.push([p]);
    else if (last !== undefined) last.push(p);
    else lines.push([p]);
  }
  return lines.map((line) => {
    const out: MarkerLabelPiece[] = [];
    let at = 0;
    line.forEach((p, i) => {
      if (p.left > at)
        out.push({ kind: 'space', key: `s${String(i)}`, widthPct: round2(p.left - at) });
      out.push({
        kind: 'label',
        key: `l${String(i)}`,
        widthPct: W,
        align: p.align,
        title: p.title,
        date: p.date,
      });
      at = p.left + W;
    });
    return out;
  });
}
