import { DISCOVERY_RULES_KEY, parseDiscoveryRules, readDiscoveryRules } from './discovery-rules';
import type { DiscoveryRules } from './discovery-rules';
import { createAuditEvent } from '../domain/audit/audit-event';
import { isValidTimeZone } from '../domain/shared/dates';
import { conflict, validationError } from '../domain/shared/domain-error';
import { isValidCurrencyCode } from '../domain/shared/money';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import {
  CONTACT_ACCOUNT_RE,
  CONTACT_KEY_RE,
  contactSettingKey,
  JSM_ID_RE,
  JSM_REQUEST_TYPE_KEY,
  JSM_SERVICE_DESK_KEY,
} from './acceptance-config';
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

export type { DiscoveryRules } from './discovery-rules';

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
  /** JSM service desk acceptance requests are raised in; null until an administrator chooses one. */
  readonly jsmServiceDeskId: string | null;
  /** JSM request type used for them; null until chosen. */
  readonly jsmRequestTypeId: string | null;
  /** Auto-discovery rules (ADR 0019); null until an administrator saves them. */
  readonly discovery: DiscoveryRules | null;
}

/**
 * Whether the editor group works, as far as Kept can tell for the administrator looking at it.
 * Kept asks Jira only about the invoking user's own groups (scope `read:jira-user`), so it can say
 * whether *you* are in the group, not whether the group exists or who else is in it.
 *  - NOT_SET: no group is named, so nobody is an editor.
 *  - MEMBER / NOT_MEMBER: Jira answered for you.
 *  - UNVERIFIED: Jira could not be asked just now; this is not the same as "not set".
 */
export type EditorGroupCheck = 'NOT_SET' | 'MEMBER' | 'NOT_MEMBER' | 'UNVERIFIED';

/** The group name the setup instructions suggest. Kept never creates or picks a group itself. */
export const SUGGESTED_EDITOR_GROUP = 'kept-commitment-editors';

export interface SettingsResponse extends SettingsView {
  readonly editorGroupCheck: EditorGroupCheck;
}

async function editorGroupCheck(
  deps: Deps,
  caller: Caller,
  view: SettingsView,
): Promise<SettingsResponse> {
  if (view.editorGroup === null || view.editorGroup.trim() === '') {
    return { ...view, editorGroupCheck: 'NOT_SET' };
  }
  try {
    const member = await deps.authorizer.isEditor(caller.accountId);
    return { ...view, editorGroupCheck: member ? 'MEMBER' : 'NOT_MEMBER' };
  } catch {
    deps.logger.error('settings.editor_group_check_failed', {});
    return { ...view, editorGroupCheck: 'UNVERIFIED' };
  }
}

export interface SettingsPatch {
  readonly editorGroup?: unknown;
  readonly timeZone?: unknown;
  readonly currency?: unknown;
  readonly riskMarginDays?: unknown;
  readonly unplannedWindowDays?: unknown;
  readonly vendorName?: unknown;
  readonly jsmServiceDeskId?: unknown;
  readonly jsmRequestTypeId?: unknown;
  /** `{ [customerKey]: accountId | '' }`: who each customer's acceptance requests are raised for. */
  readonly customerContacts?: unknown;
  /** Auto-discovery rules, validated by `parseDiscoveryRules`. */
  readonly discovery?: unknown;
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
  const [group, zone, currency, margin, window, vendor, desk, requestType, discovery] =
    await Promise.all([
      deps.settings.get(EDITOR_GROUP_KEY),
      deps.settings.get(TIME_ZONE_KEY),
      deps.settings.get(CURRENCY_KEY),
      deps.settings.get(SETTING_KEYS.riskMarginDays),
      deps.settings.get(SETTING_KEYS.unplannedWindowDays),
      deps.settings.get(VENDOR_NAME_KEY),
      deps.settings.get(JSM_SERVICE_DESK_KEY),
      deps.settings.get(JSM_REQUEST_TYPE_KEY),
      deps.settings.get(DISCOVERY_RULES_KEY),
    ]);
  const m = margin === null ? NaN : Number(margin);
  const w = window === null ? NaN : Number(window);
  return {
    editorGroup: group,
    ...toDisplaySettings(zone, currency),
    riskMarginDays: Number.isInteger(m) ? m : 7,
    unplannedWindowDays: Number.isInteger(w) ? w : 90,
    vendorName: vendor === null || vendor.trim() === '' ? null : vendor,
    jsmServiceDeskId: desk !== null && JSM_ID_RE.test(desk) ? desk : null,
    jsmRequestTypeId: requestType !== null && JSM_ID_RE.test(requestType) ? requestType : null,
    discovery: readDiscoveryRules(discovery),
  };
}

/** Settings contain no commercial data; any Jira administrator may read them. */
export async function getSettings(deps: Deps, caller: Caller): Promise<Result<SettingsResponse>> {
  const allowed = await requireAdmin(deps, caller);
  return allowed.ok ? ok(await editorGroupCheck(deps, caller, await readSettings(deps))) : allowed;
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
): Promise<Result<SettingsResponse>> {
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
  for (const [field, key] of [
    ['jsmServiceDeskId', JSM_SERVICE_DESK_KEY],
    ['jsmRequestTypeId', JSM_REQUEST_TYPE_KEY],
  ] as const) {
    const raw = p[field];
    if (raw === undefined) continue;
    const id = typeof raw === 'number' ? String(raw) : raw;
    if (typeof id !== 'string' || (id !== '' && !JSM_ID_RE.test(id))) {
      return err(validationError(field, 'Choose one from the list, or leave it blank.'));
    }
    writes.push([key, id]);
  }
  if (p.customerContacts !== undefined) {
    const contacts = parseContacts(p.customerContacts);
    if (!contacts.ok) return contacts;
    writes.push(...contacts.value);
  }
  if (p.discovery !== undefined) {
    const rules = parseDiscoveryRules(p.discovery);
    if (!rules.ok) {
      const field =
        rules.error.field === 'discovery' ? 'discovery' : `discovery.${rules.error.field ?? ''}`;
      return err(validationError(field, rules.error.message));
    }
    writes.push([DISCOVERY_RULES_KEY, JSON.stringify(rules.value)]);
  }
  const respond = async (): Promise<Result<SettingsResponse>> =>
    ok(await editorGroupCheck(deps, caller, await readSettings(deps)));
  if (writes.length === 0) return respond();

  // A retry of a change that already took effect (lost reply, crash after the write) is a no-op.
  const settledFirst = await settlePendingSettings(deps);
  if (!settledFirst) return err(conflict(FINALISING));
  const before = await readSettings(deps);
  const current = await Promise.all(writes.map(([key]) => deps.settings.get(key)));
  const changes = writes.filter(([, value], i) => (current[i] ?? '') !== value);
  if (changes.length === 0) return respond();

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
  return respond();
}

const MAX_CONTACTS = 200;

/** Validates the customer -> portal-contact map and turns it into hashed setting keys. */
function parseContacts(raw: unknown): Result<[string, string][]> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return err(validationError('customerContacts', 'customerContacts must be an object.'));
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CONTACTS) {
    return err(validationError('customerContacts', 'Too many customers in one change.'));
  }
  const out: [string, string][] = [];
  for (const [customerKey, account] of entries) {
    if (customerKey.length === 0 || customerKey.length > 320) {
      return err(validationError('customerContacts', 'A customer is not recognised.'));
    }
    if (
      typeof account !== 'string' ||
      (account !== '' && !CONTACT_ACCOUNT_RE.test(account.trim()))
    ) {
      return err(
        validationError('customerContacts', 'Use the Atlassian account id of the portal customer.'),
      );
    }
    out.push([contactSettingKey(customerKey), account.trim()]);
  }
  return ok(out);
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
  JSM_SERVICE_DESK_KEY,
  JSM_REQUEST_TYPE_KEY,
  // Validated before the event was written, and re-validated on every read (readDiscoveryRules).
  DISCOVERY_RULES_KEY,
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
    if (!(REDOABLE_KEYS.includes(key) || CONTACT_KEY_RE.test(key)) || typeof value !== 'string') {
      return null;
    }
    out.push([key, value]);
  }
  return out;
}
