/**
 * Pure words and geometry for the Horizon Matrix header: the quarter span, and the month cells that
 * line up with the gridlines under them. The months themselves come from the server's shared axis.
 */
import type { Axis, MonthTick } from '../application/presentation/delta';

export interface MonthCell {
  readonly key: string;
  readonly label: string;
  readonly leftPct: number;
  readonly widthPct: number;
}

/** Each month runs from its own tick to the next tick (the last to the end of the axis). */
export function monthCells(months: readonly MonthTick[]): MonthCell[] {
  return months.map((m, i) => {
    const next = months[i + 1]?.pct ?? 100;
    return {
      key: `${m.label}-${String(i)}`,
      label: m.label,
      leftPct: m.pct,
      widthPct: Math.round((next - m.pct) * 100) / 100,
    };
  });
}

const quarterOf = (date: string): string =>
  `Q${String(Math.ceil(Number(date.slice(5, 7)) / 3))} ${date.slice(0, 4)}`;

/** "Q4 2026 — Q1 2027 Delta Horizon Timeline (Nov · Dec · Jan · Feb)". */
export function horizonTitle(axis: Pick<Axis, 'start' | 'end' | 'months'>): string {
  const from = quarterOf(axis.start);
  const to = quarterOf(axis.end);
  const span = from === to ? from : `${from} — ${to}`;
  const names = axis.months.map((m) => m.label.split(' ')[0] ?? m.label).join(' · ');
  return `${span} Delta Horizon Timeline${names.length > 0 ? ` (${names})` : ''}`;
}
