import { createAuditEvent } from '../domain/audit/audit-event';
import { isValidTimeZone } from '../domain/shared/dates';
import { conflict, validationError } from '../domain/shared/domain-error';
import { isValidCurrencyCode } from '../domain/shared/money';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { DEMO_CLOCK_KEY, parseDemoDate } from './demo-clock';
import { CURRENCY_KEY, TIME_ZONE_KEY, toDisplaySettings } from './display-settings';
import type { Caller, Deps } from './ports';
import { VENDOR_NAME_KEY } from './presentation/portal-view';
import { requireAdmin, SETTING_KEYS } from './support';

export {
  CURRENCY_KEY,
  DEFAULT_CURRENCY,
  DEFAULT_TIME_ZONE,
  getDisplaySettings,
  TIME_ZONE_KEY,
} from './display-settings';

export const EDITOR_GROUP_KEY = 'editor_group';

export interface SettingsView {
  readonly editorGroup: string | null;
  /** IANA zone that defines "today" for due dates and the daily sweep. */
  readonly timeZone: string;
  /** ISO 4217 code used only to display ARR (one currency per installation). */
  readonly currency: string;
  readonly riskMarginDays: number;
  readonly unplannedWindowDays: number;
  /** Name customers see in the JSM portal; null when not set (they see "Your vendor"). */
  readonly vendorName: string | null;
  /** Labelled demo clock (synthetic records only); null when off. */
  readonly demoClockDate: string | null;
}

export interface SettingsPatch {
  readonly editorGroup?: unknown;
  readonly timeZone?: unknown;
  readonly currency?: unknown;
  readonly riskMarginDays?: unknown;
  readonly unplannedWindowDays?: unknown;
  readonly vendorName?: unknown;
  readonly demoClockDate?: unknown;
}

const GROUP_RE = /^[\w .@()-]{1,255}$/u;

function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) < 32) return true;
  return false;
}

async function readSettings(deps: Deps): Promise<SettingsView> {
  const [group, zone, currency, margin, window, vendor, demo] = await Promise.all([
    deps.settings.get(EDITOR_GROUP_KEY),
    deps.settings.get(TIME_ZONE_KEY),
    deps.settings.get(CURRENCY_KEY),
    deps.settings.get(SETTING_KEYS.riskMarginDays),
    deps.settings.get(SETTING_KEYS.unplannedWindowDays),
    deps.settings.get(VENDOR_NAME_KEY),
    deps.settings.get(DEMO_CLOCK_KEY),
  ]);
  const demoDate = parseDemoDate(demo);
  const m = margin === null ? NaN : Number(margin);
  const w = window === null ? NaN : Number(window);
  return {
    editorGroup: group,
    ...toDisplaySettings(zone, currency),
    riskMarginDays: Number.isInteger(m) ? m : 7,
    unplannedWindowDays: Number.isInteger(w) ? w : 90,
    vendorName: vendor === null || vendor.trim() === '' ? null : vendor,
    demoClockDate: demoDate.ok ? demoDate.value : null,
  };
}

/** Settings contain no commercial data; any Jira administrator may read them. */
export async function getSettings(deps: Deps, caller: Caller): Promise<Result<SettingsView>> {
  const allowed = await requireAdmin(deps, caller);
  return allowed.ok ? ok(await readSettings(deps)) : allowed;
}

/**
 * Only a Jira administrator may name the editor group or tune the forecast thresholds. That is
 * the bootstrap path: with no group configured nobody is an editor (fail closed) until an admin
 * chooses one. Each change is validated first and audited with before/after.
 */
export async function updateSettings(
  deps: Deps,
  caller: Caller,
  patch: unknown,
): Promise<Result<SettingsView>> {
  const allowed = await requireAdmin(deps, caller);
  if (!allowed.ok) return allowed;
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    return err(validationError('settings', 'settings must be an object.'));
  }
  const p = patch as SettingsPatch;
  const writes: [string, string][] = [];

  if (p.editorGroup !== undefined) {
    if (typeof p.editorGroup !== 'string' || !GROUP_RE.test(p.editorGroup.trim())) {
      return err(validationError('editorGroup', 'editorGroup must be a Jira group name.'));
    }
    writes.push([EDITOR_GROUP_KEY, p.editorGroup.trim()]);
  }
  if (p.timeZone !== undefined) {
    if (typeof p.timeZone !== 'string' || !isValidTimeZone(p.timeZone.trim())) {
      return err(
        validationError('timeZone', 'timeZone must be an IANA zone such as Europe/Berlin.'),
      );
    }
    writes.push([TIME_ZONE_KEY, p.timeZone.trim()]);
  }
  if (p.currency !== undefined) {
    if (typeof p.currency !== 'string' || !isValidCurrencyCode(p.currency.trim().toUpperCase())) {
      return err(validationError('currency', 'currency must be an ISO 4217 code such as USD.'));
    }
    writes.push([CURRENCY_KEY, p.currency.trim().toUpperCase()]);
  }
  if (p.riskMarginDays !== undefined) {
    const n = intIn(p.riskMarginDays, 0, 365);
    if (n === null) return err(validationError('riskMarginDays', 'Use a whole number 0-365.'));
    writes.push([SETTING_KEYS.riskMarginDays, String(n)]);
  }
  if (p.unplannedWindowDays !== undefined) {
    const n = intIn(p.unplannedWindowDays, 0, 730);
    if (n === null) return err(validationError('unplannedWindowDays', 'Use a whole number 0-730.'));
    writes.push([SETTING_KEYS.unplannedWindowDays, String(n)]);
  }
  if (p.vendorName !== undefined) {
    const v = typeof p.vendorName === 'string' ? p.vendorName.trim() : null;
    if (v === null || v.length > 100 || hasControlCharacter(v)) {
      return err(validationError('vendorName', 'Use at most 100 characters, or leave it blank.'));
    }
    writes.push([VENDOR_NAME_KEY, v]);
  }
  if (p.demoClockDate !== undefined) {
    const d = parseDemoDate(p.demoClockDate);
    if (!d.ok) return err(d.error);
    writes.push([DEMO_CLOCK_KEY, d.value ?? '']);
  }
  if (writes.length === 0) return ok(await readSettings(deps));

  // A retry of a change that already took effect (lost reply, crash after the write) is a no-op.
  const settledFirst = await settlePendingSettings(deps);
  if (!settledFirst) return err(conflict(FINALISING));
  const before = await readSettings(deps);
  const current = await Promise.all(writes.map(([key]) => deps.settings.get(key)));
  const changes = writes.filter(([, value], i) => current[i] !== value);
  if (changes.length === 0) return ok(before);

  // Write-ahead: the event, carrying exactly what must be written, claims the single outbox slot
  // first; the settings are written second; the event is copied to the audit table last. A crash
  // anywhere leaves the event, and `settlePendingSettings` redoes the idempotent writes (ADR 0007).
  const changeMap = Object.fromEntries(changes);
  const built = createAuditEvent({
    id: deps.ids(),
    commitmentId: null,
    type: 'SETTINGS_CHANGED',
    actor: caller.accountId,
    at: deps.clock.now(),
    before,
    after: { changes: changeMap },
    correlationId: deps.ids(),
  });
  if (!built.ok) throw built.error;
  if (!(await deps.settings.claimPendingAudit(built.value))) {
    return err(conflict(FINALISING));
  }
  if (!(await settlePendingSettings(deps))) {
    deps.logger.error('settings.settle_deferred', {});
    return err(conflict(FINALISING));
  }
  return ok(await readSettings(deps));
}

const FINALISING = 'A previous settings change is still being finalised. Try again in a moment.';

/**
 * Completes the settings change held in the outbox slot: redo the writes it names, copy the event
 * to the audit table, clear the slot. Every step is idempotent. False when it could not finish.
 */
export async function settlePendingSettings(deps: Deps): Promise<boolean> {
  let event;
  try {
    event = await deps.settings.getPendingAudit();
  } catch {
    deps.logger.error('settings.pending_unreadable', {});
    return false;
  }
  if (event === null) return true;
  try {
    const changes = parseChanges(event.afterJson);
    if (changes === null) throw new Error('unusable pending settings event');
    for (const [key, value] of changes) await deps.settings.set(key, value, event.actor, event.at);
    await deps.audit.append(event);
    await deps.settings.clearPendingAudit(event.id);
    return true;
  } catch {
    deps.logger.error('settings.settle_deferred', {});
    return false;
  }
}

const REDOABLE_KEYS: readonly string[] = [
  EDITOR_GROUP_KEY,
  TIME_ZONE_KEY,
  CURRENCY_KEY,
  SETTING_KEYS.riskMarginDays,
  SETTING_KEYS.unplannedWindowDays,
  VENDOR_NAME_KEY,
  DEMO_CLOCK_KEY,
];

function parseChanges(json: string | null): [string, string][] | null {
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const changes = (parsed as { changes?: unknown }).changes;
  if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) return null;
  const out: [string, string][] = [];
  for (const [key, value] of Object.entries(changes)) {
    // Only known keys with string values may be redone: the slot never becomes a generic writer.
    if (!REDOABLE_KEYS.includes(key) || typeof value !== 'string') return null;
    out.push([key, value]);
  }
  return out;
}
