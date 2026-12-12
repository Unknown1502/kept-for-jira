import { PersistenceError } from './errors';
import type { Deps } from './ports';

/** Settings key of the per-site C-### counter (a reserved key, never a user setting). */
export const REFERENCE_COUNTER_KEY = '_reference_counter';
const FIRST = 101;
const MAX_ATTEMPTS = 8;

function parseCounter(value: string | null): number {
  if (value === null) return FIRST;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < FIRST) {
    throw new PersistenceError('CORRUPT_ROW', 'The commitment reference counter is unreadable.');
  }
  return n;
}

/**
 * Allocates the next sequential reference (C-101, C-102, ...) with a single-statement
 * compare-and-set on the counter, retried on contention. Forge SQL has no transactions, so two
 * concurrent creates can never receive the same number: only one compare-and-set wins.
 */
export async function allocateReference(deps: Deps, actor: string): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const current = await deps.settings.get(REFERENCE_COUNTER_KEY);
    const n = parseCounter(current);
    if (
      await deps.settings.compareAndSet(
        REFERENCE_COUNTER_KEY,
        current,
        String(n + 1),
        actor,
        deps.clock.now(),
      )
    ) {
      return `C-${String(n)}`;
    }
  }
  throw new PersistenceError(
    'UNAVAILABLE',
    'Could not allocate a commitment reference. Try again.',
  );
}

/** Moves the counter past `reference` (e.g. after seeding fixed references). Never moves it back. */
export async function reserveThrough(deps: Deps, reference: string, actor: string): Promise<void> {
  const used = Number(reference.replace(/^C-/, ''));
  if (!Number.isSafeInteger(used)) return;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const current = await deps.settings.get(REFERENCE_COUNTER_KEY);
    const n = parseCounter(current);
    if (n > used) return;
    if (
      await deps.settings.compareAndSet(
        REFERENCE_COUNTER_KEY,
        current,
        String(used + 1),
        actor,
        deps.clock.now(),
      )
    ) {
      return;
    }
  }
  throw new PersistenceError('UNAVAILABLE', 'Could not reserve commitment references. Try again.');
}
