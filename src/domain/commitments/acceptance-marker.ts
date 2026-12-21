import { validationError } from '../shared/domain-error';
import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';

/**
 * THE REQUEST MARKER (ADR 0023, D6). Every claim attempt draws 12 hexadecimal characters from a
 * cryptographically secure source (injected: the domain has no randomness) and writes
 * `KEPT-<marker>-C<cycle>` as the final bracketed token of the JSM request summary. A later run finds
 * the request by that token. The marker is an identifier the customer can read, never a credential:
 * no decision relies on it alone.
 *
 * Parsing is strict and anchored: the marker is the LAST ` [KEPT-<12 uppercase hex>-C<cycle>]` group of
 * the summary and is compared for equality. It is never matched as a substring of the summary or of
 * any JSON, so `-C1` never matches `-C10` and a marker-shaped word inside a title is ignored.
 */
export const MARKER_LENGTH = 12;
const MARKER_RE = /^[0-9A-F]{12}$/;
/** Greedy title, one space, then the single trailing group. `.` does not cross a line break. */
const SUMMARY_RE = /^(.*) \[KEPT-([0-9A-F]{12})-C([1-9][0-9]{0,5})\]$/;
const MAX_CYCLE = 999_999;

export function isRequestMarker(value: unknown): value is string {
  return typeof value === 'string' && MARKER_RE.test(value);
}

function isCycle(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_CYCLE;
}

/** `KEPT-<marker>-C<cycle>`. The caller passes a validated marker and cycle. */
export function markerToken(marker: string, cycle: number): string {
  return `KEPT-${marker}-C${String(cycle)}`;
}

/** The suffix appended to the request summary. */
export function summarySuffix(marker: string, cycle: number): string {
  return ` [${markerToken(marker, cycle)}]`;
}

export interface ParsedMarker {
  readonly marker: string;
  readonly cycle: number;
}

/** The marker group at the end of a summary, or null when there is not exactly that shape. */
export function parseSummaryMarker(summary: unknown): ParsedMarker | null {
  if (typeof summary !== 'string') return null;
  const m = SUMMARY_RE.exec(summary);
  if (m === null) return null;
  return { marker: m[2] ?? '', cycle: Number(m[3]) };
}

/** True only when the summary's final marker group equals this marker and cycle. */
export function summaryCarriesMarker(summary: unknown, marker: string, cycle: number): boolean {
  const parsed = parseSummaryMarker(summary);
  return parsed !== null && parsed.marker === marker && parsed.cycle === cycle;
}

/**
 * The JQL that asks Jira for issues whose summary holds the whole marker token. Only a validated
 * marker and a bounded integer ever reach the query text. Jira's search is an index, so the answer
 * is evidence, never proof of absence.
 */
export function buildMarkerJql(marker: unknown, cycle: unknown): Result<string> {
  if (!isRequestMarker(marker)) return err(validationError('marker', 'Not a request marker.'));
  if (!isCycle(cycle)) return err(validationError('cycle', 'Not a delivery cycle.'));
  return ok(`summary ~ "\\"${markerToken(marker, cycle)}\\""`);
}
