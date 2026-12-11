import { isValidTimeZone } from '../domain/shared/dates';
import { forbidden, validationError } from '../domain/shared/domain-error';
import { isValidCurrencyCode } from '../domain/shared/money';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';
import { appendAudit, SETTING_KEYS } from './support';

export const EDITOR_GROUP_KEY = 'editor_group';
export const TIME_ZONE_KEY = 'time_zone';
export const CURRENCY_KEY = 'currency';
export const DEFAULT_TIME_ZONE = 'UTC';
export const DEFAULT_CURRENCY = 'USD';

export interface SettingsView {
  readonly editorGroup: string | null;
  /** IANA zone that defines "today" for due dates and the daily sweep. */
  readonly timeZone: string;
  /** ISO 4217 code used only to display ARR (one currency per installation). */
  readonly currency: string;
  readonly riskMarginDays: number;
  readonly unplannedWindowDays: number;
}

export interface SettingsPatch {
  readonly editorGroup?: unknown;
  readonly timeZone?: unknown;
  readonly currency?: unknown;
  readonly riskMarginDays?: unknown;
  readonly unplannedWindowDays?: unknown;
}

const GROUP_RE = /^[\w .@()-]{1,255}$/u;

async function requireAdmin(deps: Deps, caller: Caller): Promise<Result<null>> {
  let admin = false;
  try {
    admin = await deps.authorizer.isJiraAdmin(caller.accountId);
  } catch {
    deps.logger.error('authz.admin_check_failed', {});
  }
  return admin ? ok(null) : err(forbidden('Only Jira administrators can change settings.'));
}

function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

async function readSettings(deps: Deps): Promise<SettingsView> {
  const [group, zone, currency, margin, window] = await Promise.all([
    deps.settings.get(EDITOR_GROUP_KEY),
    deps.settings.get(TIME_ZONE_KEY),
    deps.settings.get(CURRENCY_KEY),
    deps.settings.get(SETTING_KEYS.riskMarginDays),
    deps.settings.get(SETTING_KEYS.unplannedWindowDays),
  ]);
  const m = margin === null ? NaN : Number(margin);
  const w = window === null ? NaN : Number(window);
  return {
    editorGroup: group,
    timeZone: zone !== null && isValidTimeZone(zone) ? zone : DEFAULT_TIME_ZONE,
    currency: currency !== null && isValidCurrencyCode(currency) ? currency : DEFAULT_CURRENCY,
    riskMarginDays: Number.isInteger(m) ? m : 7,
    unplannedWindowDays: Number.isInteger(w) ? w : 90,
  };
}

/** Non-sensitive display settings every signed-in user needs to render dates and amounts. */
export async function getDisplaySettings(
  deps: Deps,
): Promise<Pick<SettingsView, 'timeZone' | 'currency'>> {
  const { timeZone, currency } = await readSettings(deps);
  return { timeZone, currency };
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
  if (writes.length === 0) return ok(await readSettings(deps));

  const before = await readSettings(deps);
  const at = deps.clock.now();
  for (const [key, value] of writes) await deps.settings.set(key, value, caller.accountId, at);
  const after = await readSettings(deps);
  await appendAudit(deps, {
    commitmentId: null,
    type: 'SETTINGS_CHANGED',
    actor: caller.accountId,
    before,
    after,
    correlationId: deps.ids(),
  });
  return ok(after);
}
