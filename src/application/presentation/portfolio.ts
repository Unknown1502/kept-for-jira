import type { Commitment } from '../../domain/commitments/commitment.entity';
import type { EvaluationStatus, ForecastDriver } from '../../domain/forecast/forecast.types';
import { parseDateOnly, toDateOnlyInZone } from '../../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../../domain/shared/dates';
import type { CommitmentLink, Deps, StoredEvaluation } from '../ports';
import { consequenceThreshold } from './delta';
import type { DeltaInput } from './delta';
import { formatDate, formatMoney, formatShortDate } from './format';

/**
 * Read-side loading shared by the ledger, the risk queue and the detail view. Everything here
 * only reads; the engine's stored evaluations are the single source of every status and number.
 */
export interface Loaded {
  readonly commitment: Commitment;
  readonly latest: StoredEvaluation | null;
  /** Newest first. */
  readonly history: readonly StoredEvaluation[];
  readonly links: readonly CommitmentLink[];
  readonly drivers: readonly ForecastDriver[];
}

const PAGE = 200;
const MAX_COMMITMENTS = 1000;
const HISTORY = 20;

export function driversOf(evaluation: StoredEvaluation | null): ForecastDriver[] {
  if (evaluation === null) return [];
  try {
    const parsed = JSON.parse(evaluation.snapshotJson) as { drivers?: unknown };
    if (!Array.isArray(parsed.drivers)) return [];
    return parsed.drivers.filter(
      (d): d is ForecastDriver =>
        typeof d === 'object' &&
        d !== null &&
        typeof (d as ForecastDriver).issueKey === 'string' &&
        typeof (d as ForecastDriver).kind === 'string' &&
        typeof (d as ForecastDriver).date === 'string',
    );
  } catch {
    return [];
  }
}

export async function loadOne(deps: Deps, commitment: Commitment): Promise<Loaded> {
  const [history, links] = await Promise.all([
    deps.evaluations.history(commitment.id, HISTORY),
    deps.links.listActive(commitment.id),
  ]);
  const latest = history[0] ?? null;
  return { commitment, latest, history, links, drivers: driversOf(latest) };
}

/** Every commitment (bounded), with its evaluations and links. */
export async function loadPortfolio(deps: Deps): Promise<{ items: Loaded[]; truncated: boolean }> {
  const all: Commitment[] = [];
  let total = 0;
  for (let offset = 0; offset < MAX_COMMITMENTS; offset += PAGE) {
    const page = await deps.commitments.list(
      {},
      { limit: PAGE, offset, sortBy: 'dueDate', direction: 'asc' },
    );
    total = page.total;
    all.push(...page.items);
    if (page.items.length < PAGE) break;
  }
  const items = await Promise.all(all.map((c) => loadOne(deps, c)));
  return { items, truncated: total > all.length };
}

/** The forecast before the latest change of forecast date ("previous forecast", a hollow dot). */
export function previousForecast(history: readonly StoredEvaluation[]): DateOnly | null {
  const current = history[0]?.forecastDate ?? null;
  if (current === null) return null;
  for (const e of history.slice(1)) {
    if (e.forecastDate !== null && e.forecastDate !== current) return e.forecastDate;
  }
  return null;
}

/** When the current run of `status` started (from the stored evaluations). */
export function statusSince(history: readonly StoredEvaluation[], tz: string): DateOnly | null {
  const status = history[0]?.status;
  if (status === undefined) return null;
  let since: IsoInstant | null = null;
  for (const e of history) {
    if (e.status !== status) break;
    since = e.computedAt;
  }
  return since === null ? null : dayOf(since, tz);
}

/** The earliest stored At risk or Breached evaluation (for the warning lead time). */
export function firstAtRisk(history: readonly StoredEvaluation[], tz: string): DateOnly | null {
  const risky = history.filter((e) => e.status === 'AT_RISK' || e.status === 'BREACHED');
  const oldest = risky.at(-1);
  return oldest === undefined ? null : dayOf(oldest.computedAt, tz);
}

/** The last evaluation that was not Unknown ("Last known: At risk"). */
export function lastKnownStatus(history: readonly StoredEvaluation[]): EvaluationStatus | null {
  return history.find((e) => e.status !== 'UNKNOWN')?.status ?? null;
}

export function dayOf(instant: IsoInstant, tz: string): DateOnly {
  const d = toDateOnlyInZone(instant, tz);
  if (d.ok) return d.value;
  const fallback = parseDateOnly(instant.slice(0, 10));
  if (!fallback.ok) throw fallback.error;
  return fallback.value;
}

/** Delivery date of a delivered or fulfilled promise: the latest resolution date the engine stored. */
export function deliveredOn(l: Loaded): DateOnly | null {
  const delivered = l.history.find((e) => e.status === 'DELIVERED');
  return delivered?.forecastDate ?? null;
}

/** "Version 4.2 · Feb 12", "Due date PLAT-13 · Feb 5", or why there is no forecast. */
export function forecastSource(l: Loaded): string | null {
  const d = l.drivers[0];
  if (d !== undefined) {
    switch (d.kind) {
      case 'FIX_VERSION_RELEASE':
        return `Version ${d.label ?? '?'} · ${formatShortDate(d.date)}`;
      case 'ISSUE_DUE_DATE':
        return `Due date ${d.issueKey} · ${formatShortDate(d.date)}`;
      case 'SPRINT_END':
        return `Sprint end ${d.issueKey} · ${formatShortDate(d.date)}`;
    }
  }
  if (l.links.length === 0) return null;
  // Nothing is in progress once the work is delivered or the promise is resolved.
  if (l.latest?.status === 'UNKNOWN' || l.latest?.status === 'DELIVERED') return null;
  return 'In progress, no dates';
}

/** "PLAT-12 → version 4.2 release date Feb 12, 2027." */
export function forecastSourceLong(l: Loaded): string | null {
  const d = l.drivers[0];
  if (d === undefined) return null;
  switch (d.kind) {
    case 'FIX_VERSION_RELEASE':
      return `${d.issueKey} → version ${d.label ?? '?'} release date ${formatDate(d.date)}.`;
    case 'ISSUE_DUE_DATE':
      return `${d.issueKey} → due date ${formatDate(d.date)}.`;
    case 'SPRINT_END':
      return `${d.issueKey} → sprint end ${formatDate(d.date)}.`;
  }
}

export type ArrCell =
  | { readonly kind: 'value'; readonly minor: number; readonly text: string }
  | { readonly kind: 'not-in-source'; readonly text: 'Not in source' }
  | { readonly kind: 'not-set'; readonly text: 'Not set' }
  | { readonly kind: 'restricted'; readonly text: 'Restricted' };

/**
 * ARR for a cell. For a non-editor the value is never read into the response: the cell only
 * says "Restricted". A missing value says why it is missing (seeded data: "Not in source").
 */
export function arrCell(c: Commitment, editor: boolean, currency: string): ArrCell {
  if (!editor) return { kind: 'restricted', text: 'Restricted' };
  if (c.arr === null) {
    return c.isSynthetic
      ? { kind: 'not-in-source', text: 'Not in source' }
      : { kind: 'not-set', text: 'Not set' };
  }
  return { kind: 'value', minor: c.arr, text: formatMoney(c.arr, currency) };
}

export function deltaInputOf(l: Loaded, today: DateOnly): DeltaInput {
  const c = l.commitment;
  const delivered =
    c.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE' || c.lifecycleState === 'FULFILLED'
      ? deliveredOn(l)
      : null;
  const status = l.latest?.status ?? 'UNKNOWN';
  return {
    status,
    dueDate: c.dueDate,
    forecastDate: status === 'UNKNOWN' ? null : (l.latest?.forecastDate ?? null),
    previousForecastDate: previousForecast(l.history),
    deliveredOn: delivered,
    today,
    thresholdDate: consequenceThreshold(c.consequence, c.dueDate)?.date ?? null,
  };
}

export function issueLabel(links: readonly CommitmentLink[]): string {
  if (links.length === 0) return 'No linked work';
  const primary = links.filter((l) => l.role === 'PRIMARY').map((l) => l.issueKey);
  const keys = (primary.length > 0 ? primary : links.map((l) => l.issueKey)).sort();
  return keys.length > 2
    ? `${keys.slice(0, 2).join(', ')} +${String(keys.length - 2)}`
    : keys.join(', ');
}
