/**
 * Turns the Promise Delta geometry (computed by the presentation layer) into flat rows of
 * percentage-wide pieces, so UI Kit can draw it with `Box` + `Inline` and xcss widths: no absolute
 * positioning and no measuring. Pure: positions come from the server; nothing is re-derived here.
 */
import type {
  DeltaGeometry,
  MarkerKind,
  MonthTick,
  PlacedLabel,
} from '../application/presentation/delta';

export type TrackPiece =
  | { readonly kind: 'line'; readonly key: string; readonly widthPct: number }
  | {
      readonly kind: 'bar';
      readonly key: string;
      readonly widthPct: number;
      readonly token: string;
      readonly dashed: boolean;
    }
  | {
      readonly kind: 'marker';
      readonly key: string;
      readonly marker: MarkerKind;
      readonly clamped: 'before' | 'after' | null;
    }
  | { readonly kind: 'tick'; readonly key: string };

export type LabelPiece =
  | { readonly kind: 'space'; readonly key: string; readonly widthPct: number }
  | {
      readonly kind: 'label';
      readonly key: string;
      readonly text: string;
      readonly widthPct: number;
    };

/** A position on the track: never outside 0-100, never NaN, two decimals. */
function clampPct(n: number): number {
  if (!Number.isFinite(n)) return n === Number.POSITIVE_INFINITY ? 100 : 0;
  return Math.round(Math.min(100, Math.max(0, n)) * 100) / 100;
}

const MARKER_ORDER: Readonly<Record<MarkerKind, number>> = {
  threshold: 0,
  previous: 1,
  stake: 2,
  forecast: 3,
  delivered: 4,
  today: 5,
};

export interface TrackOptions {
  /** Draw a thin tick at each real month start (the detail page's calendar axis). */
  readonly ticks?: boolean;
}

export function trackPieces(g: DeltaGeometry, options: TrackOptions = {}): TrackPiece[] {
  const bar =
    g.bar === null
      ? null
      : {
          from: clampPct(Math.min(g.bar.fromPct, g.bar.toPct)),
          to: clampPct(Math.max(g.bar.fromPct, g.bar.toPct)),
          token: g.bar.token,
          dashed: g.bar.dashed,
        };
  const markers = g.markers
    .map((m) => ({ ...m, pct: clampPct(m.pct) }))
    .sort((a, b) => a.pct - b.pct || MARKER_ORDER[a.kind] - MARKER_ORDER[b.kind]);
  const ticks = options.ticks === true ? g.axis.months.map((m) => clampPct(m.pct)) : [];
  const points = [
    ...new Set([
      0,
      100,
      ...markers.map((m) => m.pct),
      ...ticks,
      ...(bar ? [bar.from, bar.to] : []),
    ]),
  ].sort((a, b) => a - b);

  const out: TrackPiece[] = [];
  points.forEach((p, i) => {
    for (const m of markers) {
      if (m.pct === p) {
        out.push({ kind: 'marker', key: `m-${m.kind}`, marker: m.kind, clamped: m.clamped });
      }
    }
    ticks.forEach((t, n) => {
      if (t === p) out.push({ kind: 'tick', key: `t-${String(n)}` });
    });
    const next = points[i + 1];
    if (next === undefined) return;
    const widthPct = Math.round((next - p) * 100) / 100;
    if (bar !== null && bar.to > bar.from && p >= bar.from && next <= bar.to) {
      out.push({
        kind: 'bar',
        key: `b-${String(i)}`,
        widthPct,
        token: bar.token,
        dashed: bar.dashed,
      });
    } else {
      out.push({ kind: 'line', key: `l-${String(i)}`, widthPct });
    }
  });
  return out;
}

/**
 * One row of labels as spacers and labels, left to right. The placement (300/600/900 px) already
 * guarantees no overlap; this still repairs bad input, so a label can wrap but never leave the row.
 */
export function labelPieces(labels: readonly PlacedLabel[]): LabelPiece[] {
  const out: LabelPiece[] = [];
  let at = 0;
  for (const l of [...labels].sort((a, b) => a.leftPct - b.leftPct)) {
    const left = Math.max(at, clampPct(l.leftPct));
    const width = Math.max(0, Math.min(clampPct(l.widthPct), 100 - left));
    if (left > at) out.push({ kind: 'space', key: `s-${l.id}`, widthPct: round2(left - at) });
    out.push({ kind: 'label', key: `t-${l.id}`, text: l.text, widthPct: round2(width) });
    at = left + width;
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The month names above the ledger's shared calendar. Each label runs from its tick to the next
 * shown tick; a long axis shows every few months so labels never crowd each other. A label whose
 * cell is narrower than `minPct` of the track (a month that starts near the right edge) is left
 * out, since its text would be cut; the month's tick on the track stays.
 */
export function monthHeader(months: readonly MonthTick[], maxLabels = 6, minPct = 0): LabelPiece[] {
  if (months.length === 0) return [];
  const stride = Math.max(1, Math.ceil(months.length / maxLabels));
  const shown = months
    .filter((_, i) => i % stride === 0)
    .map((m) => ({ text: m.label, pct: clampPct(m.pct) }));
  const out: LabelPiece[] = [];
  let at = 0;
  shown.forEach((m, i) => {
    const left = Math.max(at, m.pct);
    const next = shown[i + 1]?.pct ?? 100;
    const width = Math.max(0, Math.max(left, next) - left);
    if (width < minPct) return;
    if (left > at) out.push({ kind: 'space', key: `ms-${String(i)}`, widthPct: round2(left - at) });
    out.push({ kind: 'label', key: `mt-${String(i)}`, text: m.text, widthPct: round2(width) });
    at = left + width;
  });
  return out;
}
