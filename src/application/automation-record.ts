import type { IsoInstant } from '../domain/shared/dates';
import type { SettingsRepository } from './ports';

/** Settings keys under which scheduled runs leave a one-line, non-sensitive outcome record. */
export const LAST_SWEEP_KEY = 'last_sweep';
export const LAST_MIGRATION_KEY = 'last_migration';
const SYSTEM_ACTOR = 'system';

export interface RunRecord {
  readonly at: IsoInstant;
  /** Plain counters only (examined, failures, ...): never names, amounts or text. */
  readonly counts: Readonly<Record<string, number>>;
}

/** Best effort: a failure to record must never fail the run it describes. */
export async function recordRun(
  settings: SettingsRepository,
  key: string,
  at: IsoInstant,
  counts: Readonly<Record<string, number>>,
): Promise<boolean> {
  try {
    await settings.set(key, JSON.stringify({ at, counts }), SYSTEM_ACTOR, at);
    return true;
  } catch {
    return false;
  }
}

function isCounts(value: unknown): value is Record<string, number> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

/** A malformed or missing record reads as "no run observed", never as a failure. */
export async function readRun(
  settings: SettingsRepository,
  key: string,
): Promise<RunRecord | null> {
  let raw: string | null;
  try {
    raw = await settings.get(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { at, counts } = parsed as { at?: unknown; counts?: unknown };
    if (typeof at !== 'string' || !isCounts(counts)) return null;
    return { at: at as IsoInstant, counts };
  } catch {
    return null;
  }
}
