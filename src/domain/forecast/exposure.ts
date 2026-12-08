import { isOpenLifecycleState } from '../commitments/commitment.entity';
import type { LifecycleState } from '../commitments/commitment.entity';
import type { DateOnly } from '../shared/dates';
import { addMinorUnits } from '../shared/money';
import type { MinorUnits } from '../shared/money';
import { ok } from '../shared/result';
import type { Result } from '../shared/result';
import type { EvaluationStatus } from './forecast.types';

export interface ExposureItem {
  readonly commitmentId: string;
  readonly customerKey: string;
  readonly customerName: string;
  readonly dueDate: DateOnly;
  readonly arr: MinorUnits;
  readonly lifecycleState: LifecycleState;
  readonly riskStatus: EvaluationStatus;
  readonly isSynthetic: boolean;
}

export interface CustomerExposure {
  readonly customerKey: string;
  readonly customerName: string;
  readonly exposedMinor: number;
  readonly count: number;
}

export interface MonthExposure {
  /** `YYYY-MM` of the contractual due date. */
  readonly month: string;
  readonly exposedMinor: number;
  readonly count: number;
}

export interface ExposureSummary {
  readonly totalExposedMinor: number;
  readonly exposedCount: number;
  readonly byCustomer: readonly CustomerExposure[];
  readonly byDueMonth: readonly MonthExposure[];
}

export interface ExposureOptions {
  /** Demo data is excluded from real analytics unless explicitly asked for. */
  readonly includeSynthetic?: boolean;
}

const EXPOSED_STATUSES: readonly EvaluationStatus[] = ['AT_RISK', 'BREACHED'];

interface Bucket {
  total: MinorUnits;
  count: number;
  largestArr: number;
  displayName: string;
}

function accumulate(
  buckets: Map<string, Bucket>,
  key: string,
  displayName: string,
  arr: MinorUnits,
): Result<null> {
  const bucket = buckets.get(key) ?? {
    total: 0 as MinorUnits,
    count: 0,
    largestArr: -1,
    displayName,
  };
  const sum = addMinorUnits(bucket.total, arr);
  if (!sum.ok) return sum;
  bucket.total = sum.value;
  bucket.count += 1;
  // The label comes from the largest commitment; ties resolve alphabetically so output is stable.
  if (arr > bucket.largestArr || (arr === bucket.largestArr && displayName < bucket.displayName)) {
    bucket.largestArr = arr;
    bucket.displayName = displayName;
  }
  buckets.set(key, bucket);
  return ok(null);
}

/**
 * ARR exposed = ARR of OPEN commitments whose latest evaluation is AT_RISK or BREACHED. This one
 * function backs the ledger total, the per-customer view and the Rovo actions, so the three can
 * never disagree. Integer arithmetic only; overflow is an error, not a wrong number.
 */
export function computeExposure(
  items: readonly ExposureItem[],
  options: ExposureOptions = {},
): Result<ExposureSummary> {
  const includeSynthetic = options.includeSynthetic ?? false;
  const byCustomer = new Map<string, Bucket>();
  const byMonth = new Map<string, Bucket>();
  let total = 0 as MinorUnits;
  let exposedCount = 0;

  for (const item of items) {
    if (item.isSynthetic && !includeSynthetic) continue;
    if (!isOpenLifecycleState(item.lifecycleState)) continue;
    if (!EXPOSED_STATUSES.includes(item.riskStatus)) continue;

    const sum = addMinorUnits(total, item.arr);
    if (!sum.ok) return sum;
    total = sum.value;
    exposedCount += 1;

    const customer = accumulate(byCustomer, item.customerKey, item.customerName, item.arr);
    if (!customer.ok) return customer;
    const month = accumulate(byMonth, item.dueDate.slice(0, 7), item.dueDate.slice(0, 7), item.arr);
    if (!month.ok) return month;
  }

  return ok({
    totalExposedMinor: total,
    exposedCount,
    byCustomer: [...byCustomer.entries()]
      .map(([customerKey, b]) => ({
        customerKey,
        customerName: b.displayName,
        exposedMinor: b.total,
        count: b.count,
      }))
      .sort(
        (a, b) => b.exposedMinor - a.exposedMinor || a.customerKey.localeCompare(b.customerKey),
      ),
    byDueMonth: [...byMonth.entries()]
      .map(([month, b]) => ({ month, exposedMinor: b.total, count: b.count }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  });
}
