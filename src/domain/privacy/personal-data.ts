/**
 * Personal-data reporting rules (ADR 0024). Kept stores Atlassian account IDs (never names, emails
 * or avatars), so it must report each one to Atlassian once per cycle and erase it when the account
 * is closed. Pure: no clock, no I/O; callers pass the current instant.
 */
import type { IsoInstant } from '../shared/dates';

/** What replaces an erased account ID wherever it was stored. It is not an Atlassian account ID. */
export const ERASED_ACCOUNT_ID = 'system:erased-account';

/** Atlassian's default reporting cycle. An account is reported about once per cycle. */
export const REPORT_CYCLE_DAYS = 7;

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

/**
 * Atlassian account IDs: 1-128 characters, alphanumerics, `-` and `:`. The alphabet has no quote,
 * backslash, `%` or `_`, so a valid ID is safe inside a LIKE pattern and a quoted JSON match.
 */
const ACCOUNT_ID_RE = /^[A-Za-z0-9:-]{1,128}$/;

/**
 * True for a real account ID Kept must report; false for Kept's own actors (`system`, `system:*`,
 * which includes the tombstone) and Atlassian's `unknown`.
 */
export function isReportableAccountId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ACCOUNT_ID_RE.test(value) &&
    value !== 'system' &&
    !value.startsWith('system:') &&
    value !== 'unknown'
  );
}

export function isErasedAccount(value: string): boolean {
  return value === ERASED_ACCOUNT_ID;
}

/** Keys under which stored JSON holds an account ID (audit diffs, outbox, payloads, decisions). */
const ACCOUNT_KEYS = new Set(['actor', 'by', 'createdBy', 'updatedBy', 'removedBy', 'decidedBy']);
/**
 * A customer's portal-contact setting key (`contact:<uuid>`, see `contactSettingKey`). A Settings
 * change is audited as `{ changes: { "contact:<uuid>": "<accountId>" } }`, so the key itself marks
 * the value as an account ID. Kept local so the domain stays pure.
 */
const CONTACT_KEY = /^contact:[0-9a-f-]{36}$/;
const isAccountKey = (key: string): boolean =>
  ACCOUNT_KEYS.has(key) || key.endsWith('AccountId') || CONTACT_KEY.test(key);

/**
 * JSON stored inside a JSON string exists in one place: the audit outbox, whose `beforeJson` and
 * `afterJson` fields hold the event's diff. Only those two keys are opened, one level deep, which is
 * exactly what `SqlPersonalDataStore.erase` can rewrite. A free-text value (a customer's note) that
 * happens to look like JSON is data, never a source of account IDs.
 */
const NESTED_JSON_KEYS = new Set(['beforeJson', 'afterJson']);
const MAX_DEPTH = 1;

/**
 * The account IDs a stored JSON document holds: string values under account-bearing keys, at any
 * depth, including JSON stored inside a string. Unparseable input holds none.
 */
export function accountIdsInJson(json: string | null): string[] {
  if (json === null) return [];
  const found = new Set<string>();
  visitJson(json, 0, found);
  return [...found];
}

function visitJson(json: string, depth: number, found: Set<string>): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return;
  }
  visit(parsed, depth, found);
}

function visit(value: unknown, depth: number, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) visit(item, depth, found);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'string') {
      if (isAccountKey(key) && isReportableAccountId(child)) found.add(child);
      else if (NESTED_JSON_KEYS.has(key) && depth < MAX_DEPTH && /^\s*[[{]/.test(child)) {
        visitJson(child, depth + 1, found);
      }
    } else {
      visit(child, depth, found);
    }
  }
}

/** An account ID found in Kept's data, with the oldest instant a row referencing it was written. */
export interface StoredAccount {
  readonly accountId: string;
  readonly firstSeenAt: IsoInstant;
}

/** A registry entry: what is reported, and when. */
export interface RegisteredAccount {
  readonly accountId: string;
  /** The age Atlassian receives as `updatedAt`: when Kept first stored the ID (or last refreshed it). */
  readonly storedSince: IsoInstant;
  readonly lastReportedAt: IsoInstant | null;
}

export interface RegistryPlan {
  /** Stored but not registered yet. */
  readonly add: readonly StoredAccount[];
  /** Registered but no longer stored anywhere (nothing left to report). */
  readonly drop: readonly string[];
}

/**
 * Brings the registry in line with what is stored. An existing entry keeps its `storedSince`: it is
 * already the oldest time (or the time of the last refresh after an `updated` answer).
 */
export function newRegistrations(
  stored: readonly StoredAccount[],
  registered: readonly RegisteredAccount[],
): RegistryPlan {
  const known = new Set(registered.map((r) => r.accountId));
  const present = new Set(stored.map((s) => s.accountId));
  return {
    add: stored.filter((s) => !known.has(s.accountId)),
    drop: registered.filter((r) => !present.has(r.accountId)).map((r) => r.accountId),
  };
}

/**
 * How much earlier than a full cycle an account may be reported again. The trigger is daily and its
 * start time varies, so without a margin the run that falls a few minutes short of day 7 would push
 * the account to day 8 and break Atlassian's at-least-every-7-days rule.
 */
export const REPORT_EARLY_MARGIN_HOURS = 6;

/**
 * The accounts to report now: never reported, or reported one cycle (less the margin) ago. Never
 * reported first, then the longest waiting; at most `limit`, the rest wait for the next run.
 */
export function dueForReport(
  registered: readonly RegisteredAccount[],
  now: IsoInstant,
  limit: number,
): RegisteredAccount[] {
  const cutoff =
    Date.parse(now) - REPORT_CYCLE_DAYS * MS_PER_DAY + REPORT_EARLY_MARGIN_HOURS * MS_PER_HOUR;
  const waited = (r: RegisteredAccount): number =>
    r.lastReportedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(r.lastReportedAt);
  return registered
    .filter((r) => r.lastReportedAt === null || Date.parse(r.lastReportedAt) <= cutoff)
    .sort((a, b) => waited(a) - waited(b) || a.accountId.localeCompare(b.accountId))
    .slice(0, Math.max(0, limit));
}
