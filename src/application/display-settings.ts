import { isValidTimeZone } from '../domain/shared/dates';
import { isValidCurrencyCode } from '../domain/shared/money';
import type { Deps } from './ports';

/**
 * Read-only access to the two settings every signed-in user needs to render dates and amounts.
 * Kept apart from settings-service (which also writes) so read models and the read-only Jira issue
 * panel can format values without importing any writer.
 */
export const TIME_ZONE_KEY = 'time_zone';
export const CURRENCY_KEY = 'currency';
export const DEFAULT_TIME_ZONE = 'UTC';
export const DEFAULT_CURRENCY = 'USD';

export interface DisplaySettings {
  /** IANA zone that defines "today" for due dates and the daily sweep. */
  readonly timeZone: string;
  /** ISO 4217 code used only to display ARR (one currency per installation). */
  readonly currency: string;
}

/** Stored values that fail validation fall back to the defaults rather than reaching a formatter. */
export function toDisplaySettings(zone: string | null, currency: string | null): DisplaySettings {
  return {
    timeZone: zone !== null && isValidTimeZone(zone) ? zone : DEFAULT_TIME_ZONE,
    currency: currency !== null && isValidCurrencyCode(currency) ? currency : DEFAULT_CURRENCY,
  };
}

export async function getDisplaySettings(deps: Deps): Promise<DisplaySettings> {
  const [zone, currency] = await Promise.all([
    deps.settings.get(TIME_ZONE_KEY),
    deps.settings.get(CURRENCY_KEY),
  ]);
  return toDisplaySettings(zone, currency);
}
