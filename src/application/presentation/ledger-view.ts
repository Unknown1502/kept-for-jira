import { addDays, daysBetween } from '../../domain/shared/dates';
import type { DateOnly } from '../../domain/shared/dates';
import { ok } from '../../domain/shared/result';
import type { Result } from '../../domain/shared/result';
import {
  DEMO_CLOCK_LABEL,
  demoSuffix,
  evaluationDay,
  onDemoClock,
  readDemoClock,
} from '../demo-clock';
import { getDisplaySettings } from '../display-settings';
import type { Caller, Deps } from '../ports';
import { isEditor, loadForecastConfig } from '../support';
import { commitmentReference } from '../views';
import { ledgerAxis, ledgerRowDelta, miniDelta, miniDeltaName } from './delta';
import type { Axis, DeltaGeometry } from './delta';
import { count, formatDate, formatMoney, formatShortDate, relativeDays, slackText } from './format';
import type { SlackText } from './format';
import {
  arrCell,
  dayOf,
  deliveredOn,
  deltaInputOf,
  forecastSource,
  issueLabel,
  lastKnownStatus,
  loadPortfolio,
  statusSince,
} from './portfolio';
import type { ArrCell, Loaded } from './portfolio';
import { BUCKET_LABEL, BUCKET_ORDER, bucketOf, lifecycleDisplay, riskDisplay } from './status';
import type { LedgerBucket, LifecycleDisplay, RiskDisplay } from './status';

export const LEDGER_PAGE_SIZE = 25;

export type LedgerSort = 'urgency' | 'contractDate' | 'slack' | 'arr';

/** Contract-date window, from each row's own evaluation day; closed promises never match. */
export type LedgerDueFilter = 'ANY' | 'OVERDUE' | 'NEXT_30' | 'NEXT_90';

export interface LedgerQuery {
  readonly bucket: LedgerBucket | 'ALL';
  readonly search: string;
  readonly customer: string | null;
  readonly due: LedgerDueFilter;
  readonly sort: LedgerSort;
  readonly direction: 'asc' | 'desc';
  readonly page: number;
}

export interface SentencePart {
  readonly text: string;
  /** When set, this part is a filter link (every count in the sentence is a filter). */
  readonly bucket?: LedgerBucket;
}

export interface LedgerChip {
  readonly bucket: LedgerBucket | 'ALL';
  readonly label: string;
  readonly count: number;
  readonly glyph: string | null;
  readonly iconToken: string | null;
  readonly selected: boolean;
}

export interface LedgerRow {
  readonly id: string;
  readonly reference: string;
  readonly title: string;
  readonly customerName: string;
  readonly issueLabel: string;
  readonly bucket: LedgerBucket;
  /** Forecast risk: only while Active. */
  readonly risk: RiskDisplay | null;
  readonly lifecycle: LifecycleDisplay;
  readonly riskNote: string | null;
  readonly promised: { readonly date: string; readonly relative: string };
  readonly forecast: { readonly date: string; readonly source: string | null };
  readonly slack: SlackText | null;
  /** Shared-calendar timeline; null for Draft and Waived (no delta). */
  readonly timeline: DeltaGeometry | null;
  readonly mini: DeltaGeometry | null;
  /** The delta as a sentence: shown beside the picture and its accessible name. */
  readonly deltaName: string;
  readonly arr: ArrCell;
  readonly isSynthetic: boolean;
}

export interface LedgerView {
  readonly canEdit: boolean;
  readonly arrVisible: boolean;
  readonly total: number;
  readonly sentence: readonly SentencePart[];
  readonly stats: {
    readonly fulfilledOnTime: { readonly count: number; readonly refs: readonly string[] };
    readonly missed: { readonly count: number; readonly refs: readonly string[] };
    readonly nextContract: { readonly date: string; readonly reference: string } | null;
    readonly evaluated: string | null;
  };
  readonly chips: readonly LedgerChip[];
  readonly customers: readonly string[];
  readonly axis: Axis;
  readonly todayLabel: string;
  /** Present only while synthetic rows are evaluated on the labelled demo clock. */
  readonly demoClock: { readonly label: string; readonly date: string } | null;
  readonly rows: readonly LedgerRow[];
  readonly matching: number;
  readonly page: number;
  readonly pageSize: number;
  readonly pageCount: number;
  readonly query: LedgerQuery;
  readonly truncated: boolean;
}

const BUCKETS = new Set<string>(BUCKET_ORDER);
const SORTS: readonly LedgerSort[] = ['urgency', 'contractDate', 'slack', 'arr'];
const DUE_FILTERS: readonly LedgerDueFilter[] = ['ANY', 'OVERDUE', 'NEXT_30', 'NEXT_90'];

/** Every field is validated: the payload is untrusted. Unknown values fall back to defaults. */
export function parseLedgerQuery(raw: unknown): LedgerQuery {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const bucket =
    typeof r['bucket'] === 'string' && BUCKETS.has(r['bucket'])
      ? (r['bucket'] as LedgerBucket)
      : 'ALL';
  const search = typeof r['search'] === 'string' ? r['search'].trim().slice(0, 100) : '';
  const customer =
    typeof r['customer'] === 'string' && r['customer'].length > 0
      ? r['customer'].slice(0, 255)
      : null;
  const due = DUE_FILTERS.find((d) => d === r['due']) ?? 'ANY';
  const sort = SORTS.find((s) => s === r['sort']) ?? 'urgency';
  const direction = r['direction'] === 'desc' ? 'desc' : 'asc';
  const page =
    typeof r['page'] === 'number' && Number.isInteger(r['page']) && r['page'] >= 1 ? r['page'] : 1;
  return { bucket, search, customer, due, sort, direction, page };
}

function riskNote(l: Loaded, bucket: LedgerBucket, tz: string, margin: number): string | null {
  switch (bucket) {
    case 'BREACHED':
      return 'Renegotiate or waive';
    case 'UNPLANNED':
      return 'Needs a plan';
    case 'WATCH':
      return `Under ${String(margin)}-day margin`;
    case 'AT_RISK': {
      const since = statusSince(l.history, tz);
      return since === null ? null : `Since ${formatShortDate(since)}`;
    }
    case 'UNKNOWN': {
      const last = lastKnownStatus(l.history);
      return last === null ? 'Never evaluated' : `Last known: ${riskDisplay(last).label}`;
    }
    case 'DELIVERED':
      return 'Waiting for the customer';
    default:
      return null;
  }
}

function buildRow(
  l: Loaded,
  today: DateOnly,
  axis: Axis,
  editor: boolean,
  currency: string,
  tz: string,
  margin: number,
): LedgerRow {
  const c = l.commitment;
  const status = l.latest?.status ?? 'UNKNOWN';
  const bucket = bucketOf(c.lifecycleState, status);
  const active = c.lifecycleState === 'ACTIVE';
  const input = deltaInputOf(l, today);
  const delivered = deliveredOn(l);
  const showDelta = c.lifecycleState !== 'DRAFT' && c.lifecycleState !== 'WAIVED';
  const forecastDate =
    delivered ?? (status === 'UNKNOWN' ? null : (l.latest?.forecastDate ?? null));
  let forecastText: string;
  if (c.lifecycleState === 'DRAFT') forecastText = 'Not evaluated';
  else if (c.lifecycleState === 'WAIVED') forecastText = 'No forecast';
  else if (status === 'UNKNOWN') forecastText = 'Unknown';
  else forecastText = forecastDate === null ? 'No forecast' : formatDate(forecastDate);

  let slack: SlackText | null = null;
  if (active) {
    slack = slackText({
      status,
      slackDays: l.latest?.slackDays ?? null,
      dueDate: c.dueDate,
      today,
      riskMarginDays: margin,
      unknownDetail: null,
    });
  } else if (delivered !== null) {
    slack = slackText({
      status: 'DELIVERED',
      slackDays: daysBetween(delivered, c.dueDate),
      dueDate: c.dueDate,
      today,
      riskMarginDays: margin,
    });
  }
  return {
    id: c.id,
    reference: commitmentReference(c.id, c.reference),
    title: c.title,
    customerName: c.customerName,
    issueLabel: issueLabel(l.links),
    bucket,
    risk: active ? riskDisplay(status) : null,
    lifecycle: lifecycleDisplay(c.lifecycleState),
    riskNote: riskNote(l, bucket, tz, margin),
    promised: { date: formatDate(c.dueDate), relative: relativeDays(c.dueDate, today) },
    forecast: {
      date: forecastText,
      source: active || delivered !== null ? forecastSource(l) : null,
    },
    slack,
    timeline: showDelta ? ledgerRowDelta(input, axis) : null,
    mini: showDelta ? miniDelta(input) : null,
    deltaName: showDelta
      ? miniDeltaName(input, miniDelta(input))
      : c.lifecycleState === 'DRAFT'
        ? 'Draft: not evaluated until it is activated.'
        : 'Waived: no forecast.',
    arr: arrCell(c, editor, currency),
    isSynthetic: c.isSynthetic,
  };
}

function sentence(
  counts: Record<LedgerBucket, number>,
  total: number,
  arr: { recorded: number; missing: number } | null,
  currency: string,
): SentencePart[] {
  if (total === 0) return [{ text: 'No commitments yet.' }];
  const parts: SentencePart[] = [];
  if (arr !== null && arr.missing === total) {
    // Nothing recorded is not "$0 in ARR": missing ARR is never shown as zero.
    parts.push({ text: `${count(total, 'commitment')}, none with ARR recorded.` });
  } else if (arr !== null) {
    parts.push({
      text: `${count(total, 'commitment')} ${total === 1 ? 'carries' : 'carry'} ${formatMoney(arr.recorded, currency)} in ARR`,
    });
    if (arr.missing > 0) parts.push({ text: ` (${String(arr.missing)} without ARR recorded)` });
    parts.push({ text: '.' });
  } else {
    parts.push({ text: `${count(total, 'commitment')}.` });
  }
  const phrases: { bucket: LedgerBucket; text: string }[] = [];
  const add = (bucket: LedgerBucket, text: (n: number) => string): void => {
    if (counts[bucket] > 0) phrases.push({ bucket, text: text(counts[bucket]) });
  };
  add('BREACHED', (n) => `${String(n)} breached`);
  add('AT_RISK', (n) => `${String(n)} at risk`);
  add('UNKNOWN', (n) => `${String(n)} unknown`);
  add('UNPLANNED', (n) => `${String(n)} with no plan`);
  add('WATCH', (n) => `${String(n)} to watch`);
  if (phrases.length === 0) {
    parts.push({ text: ' Nothing needs attention.' });
    return parts;
  }
  phrases.forEach((p, i) => {
    const sep = i === 0 ? ' ' : i === phrases.length - 1 ? ' and ' : ', ';
    parts.push({ text: sep });
    parts.push({ text: p.text, bucket: p.bucket });
  });
  parts.push({ text: '.' });
  return parts;
}

function compareSlack(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function sortRows(
  rows: LedgerRow[],
  items: ReadonlyMap<string, Loaded>,
  sort: LedgerSort,
  direction: 'asc' | 'desc',
): LedgerRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  const urgency = (r: LedgerRow): number => BUCKET_ORDER.indexOf(r.bucket);
  const slackOf = (r: LedgerRow): number => {
    const l = items.get(r.id);
    // Unknown slack is never "safe": it sorts with the most urgent.
    return l?.latest?.slackDays ?? Number.NEGATIVE_INFINITY;
  };
  const due = (r: LedgerRow): string => items.get(r.id)?.commitment.dueDate ?? '';
  const arr = (r: LedgerRow): number => (r.arr.kind === 'value' ? r.arr.minor : -1);
  const tie = (a: LedgerRow, b: LedgerRow): number =>
    due(a).localeCompare(due(b)) || a.reference.localeCompare(b.reference, 'en', { numeric: true });
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'contractDate':
        return (
          factor *
          (due(a).localeCompare(due(b)) ||
            a.reference.localeCompare(b.reference, 'en', { numeric: true }))
        );
      case 'slack': {
        const sa = slackOf(a);
        const sb = slackOf(b);
        return sa === sb ? tie(a, b) : factor * (sa < sb ? -1 : 1);
      }
      case 'arr':
        return factor * (arr(a) - arr(b)) || tie(a, b);
      default:
        return (
          factor * (urgency(a) - urgency(b)) || compareSlack(slackOf(a), slackOf(b)) || tie(a, b)
        );
    }
  });
}

/**
 * The global ledger (Commitments page). One read of the ledger and the stored evaluations:
 * the summary sentence, the stats line, the filter chips and the table rows are all counted from
 * the same list, so they can never disagree. ARR is in the response only for editors.
 */
export async function getLedgerView(
  deps: Deps,
  caller: Caller,
  rawQuery: unknown,
): Promise<Result<LedgerView>> {
  const query = parseLedgerQuery(rawQuery);
  const [editor, display, config, portfolio, demo] = await Promise.all([
    isEditor(deps, caller),
    getDisplaySettings(deps),
    loadForecastConfig(deps),
    loadPortfolio(deps),
    readDemoClock(deps),
  ]);
  const tz = display.timeZone;
  const items = portfolio.items;
  const byId = new Map<string, Loaded>(items.map((l) => [l.commitment.id, l]));
  // Each row is read against its own evaluation day: genuine rows the real day, synthetic rows
  // the demo date. The shared axis uses the demo date only when every row is on the demo clock.
  const dayFor = (l: Loaded): DateOnly => evaluationDay(deps, l.commitment, demo);
  const onDemo = items.filter((l) => onDemoClock(l.commitment, demo)).length;
  const today =
    onDemo > 0 && onDemo === items.length ? dayFor(items[0] as Loaded) : deps.clock.today();

  const dates: DateOnly[] = [];
  for (const l of items) {
    if (l.commitment.lifecycleState === 'DRAFT' || l.commitment.lifecycleState === 'WAIVED')
      continue;
    const input = deltaInputOf(l, dayFor(l));
    dates.push(input.dueDate);
    if (input.forecastDate !== null) dates.push(input.forecastDate);
    if (input.deliveredOn !== null) dates.push(input.deliveredOn);
  }
  const axis = ledgerAxis(dates.length === 0 ? [today] : dates, today);
  const all = items.map((l) =>
    buildRow(l, dayFor(l), axis, editor, display.currency, tz, config.riskMarginDays),
  );

  const counts = Object.fromEntries(BUCKET_ORDER.map((b) => [b, 0])) as Record<
    LedgerBucket,
    number
  >;
  for (const r of all) counts[r.bucket] += 1;

  const arrSummary = editor
    ? all.reduce(
        (acc, r) =>
          r.arr.kind === 'value'
            ? { ...acc, recorded: acc.recorded + r.arr.minor }
            : { ...acc, missing: acc.missing + 1 },
        { recorded: 0, missing: 0 },
      )
    : null;

  // Stats: counts with the ids, never a rate (source conflict C2).
  const fulfilledOnTime: string[] = [];
  const missed: string[] = [];
  for (const l of items) {
    const ref = commitmentReference(l.commitment.id, l.commitment.reference);
    const delivered = deliveredOn(l);
    if (l.commitment.lifecycleState === 'FULFILLED' && delivered !== null) {
      (delivered <= l.commitment.dueDate ? fulfilledOnTime : missed).push(ref);
    } else if (l.commitment.lifecycleState === 'ACTIVE' && l.latest?.status === 'BREACHED') {
      missed.push(ref);
    }
  }
  const upcoming = items
    .filter((l) => l.commitment.lifecycleState === 'ACTIVE' && l.commitment.dueDate >= dayFor(l))
    .sort((a, b) => a.commitment.dueDate.localeCompare(b.commitment.dueDate))[0];
  const evaluatedAt = items
    .map((l) => l.latest?.computedAt)
    .filter((x): x is NonNullable<typeof x> => x !== undefined)
    .sort()
    .at(-1);

  const chipOrder: LedgerBucket[] = [
    'BREACHED',
    'AT_RISK',
    'WATCH',
    'UNPLANNED',
    'UNKNOWN',
    'ON_TRACK',
  ];
  for (const b of ['DELIVERED', 'DRAFT', 'FULFILLED', 'WAIVED'] as const) {
    if (counts[b] > 0 || query.bucket === b) chipOrder.push(b);
  }
  const chips: LedgerChip[] = [
    {
      bucket: 'ALL',
      label: 'All',
      count: all.length,
      glyph: null,
      iconToken: null,
      selected: query.bucket === 'ALL',
    },
    ...chipOrder.map((b): LedgerChip => {
      const risk = ['BREACHED', 'AT_RISK', 'WATCH', 'UNPLANNED', 'UNKNOWN', 'ON_TRACK'].includes(b)
        ? riskDisplay(b)
        : null;
      return {
        bucket: b,
        label: BUCKET_LABEL[b],
        count: counts[b],
        glyph: risk?.glyph ?? null,
        iconToken: risk?.iconToken ?? null,
        selected: query.bucket === b,
      };
    }),
  ];

  const needle = query.search.toLowerCase();
  const inWindow = (l: Loaded | undefined): boolean => {
    if (query.due === 'ANY') return true;
    if (l === undefined) return false;
    const state = l.commitment.lifecycleState;
    if (state === 'FULFILLED' || state === 'WAIVED') return false;
    const day = dayFor(l);
    const due = l.commitment.dueDate;
    if (query.due === 'OVERDUE') return due < day;
    return due >= day && due <= addDays(day, query.due === 'NEXT_30' ? 30 : 90);
  };
  const filtered = all.filter((r) => {
    if (query.bucket !== 'ALL' && r.bucket !== query.bucket) return false;
    if (query.customer !== null && r.customerName !== query.customer) return false;
    if (!inWindow(byId.get(r.id))) return false;
    if (needle.length === 0) return true;
    const l = byId.get(r.id);
    const keys = l?.links.map((x) => x.issueKey.toLowerCase()) ?? [];
    return (
      r.title.toLowerCase().includes(needle) ||
      r.customerName.toLowerCase().includes(needle) ||
      r.reference.toLowerCase().includes(needle) ||
      keys.some((k) => k.includes(needle))
    );
  });
  const sorted = sortRows(filtered, byId, query.sort, query.direction);
  const pageCount = Math.max(1, Math.ceil(sorted.length / LEDGER_PAGE_SIZE));
  const page = Math.min(query.page, pageCount);

  return ok({
    canEdit: editor,
    arrVisible: editor,
    total: all.length,
    sentence: sentence(counts, all.length, arrSummary, display.currency),
    stats: {
      fulfilledOnTime: { count: fulfilledOnTime.length, refs: fulfilledOnTime },
      missed: { count: missed.length, refs: missed },
      nextContract:
        upcoming === undefined
          ? null
          : {
              date: formatDate(upcoming.commitment.dueDate),
              reference: commitmentReference(upcoming.commitment.id, upcoming.commitment.reference),
            },
      evaluated:
        evaluatedAt === undefined
          ? null
          : `${formatDate(dayOf(evaluatedAt, tz))}${demoSuffix(dayOf(evaluatedAt, tz), demo, onDemo > 0)}`,
    },
    chips,
    customers: [...new Set(all.map((r) => r.customerName))].sort((a, b) => a.localeCompare(b)),
    axis,
    todayLabel: `Today ${formatShortDate(today)}${onDemo > 0 && today === demo ? ', demo clock' : ''}`,
    demoClock:
      onDemo > 0 && demo !== null ? { label: DEMO_CLOCK_LABEL, date: formatDate(demo) } : null,
    rows: sorted.slice((page - 1) * LEDGER_PAGE_SIZE, page * LEDGER_PAGE_SIZE),
    matching: sorted.length,
    page,
    pageSize: LEDGER_PAGE_SIZE,
    pageCount,
    query: { ...query, page },
    truncated: portfolio.truncated,
  });
}
