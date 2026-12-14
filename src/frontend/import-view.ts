/**
 * Wording and payload helpers for the CSV import screen. Pure: the server parses, maps and
 * validates every row again on confirm; these functions only describe what it reported.
 */
import type { ImportField, ImportResult, ImportReview, RowResult } from '../application/csv-import';

/** The importable columns, in screen order. A test keeps this in step with the server's list. */
export const IMPORT_COLUMNS: readonly {
  readonly field: ImportField;
  readonly label: string;
  readonly required: boolean;
}[] = [
  { field: 'customerName', label: 'Customer', required: true },
  { field: 'title', label: 'Promise', required: true },
  { field: 'dueDate', label: 'Contract date', required: true },
  { field: 'arr', label: 'ARR (USD)', required: false },
  { field: 'consequence', label: 'Business consequence', required: false },
  { field: 'ownerAccountId', label: 'Owner', required: false },
  { field: 'graceDays', label: 'Grace days', required: false },
];

export const MAX_IMPORT_CHARS = 512 * 1024;
export const NOT_IMPORTED = '';

/** What a person chose for each field: a column index as text, or `NOT_IMPORTED`. */
export type ColumnChoice = Readonly<Partial<Record<ImportField, string>>>;

export function columnOptions(headers: readonly string[]): { label: string; value: string }[] {
  return [
    { label: 'Do not import', value: NOT_IMPORTED },
    ...headers.map((h, i) => ({
      label: h.trim() === '' ? `Column ${String(i + 1)} (no heading)` : h,
      value: String(i),
    })),
  ];
}

/** The server's automatic mapping as the screen's starting choices. */
export function choicesFromReview(mapping: ImportReview['mapping']): ColumnChoice {
  const out: Partial<Record<ImportField, string>> = {};
  for (const c of IMPORT_COLUMNS) {
    const m = mapping[c.field];
    out[c.field] = m === undefined ? NOT_IMPORTED : String(m);
  }
  return out;
}

/** The request mapping: a column number, or null for "do not import this field". */
export function mappingPayload(choice: ColumnChoice): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const c of IMPORT_COLUMNS) {
    const v = choice[c.field];
    if (v === undefined) continue;
    out[c.field] = v === NOT_IMPORTED ? null : Number(v);
  }
  return out;
}

/** An early, local check of the pasted text; the server checks again. */
export function pasteProblem(text: string): string | null {
  if (text.trim() === '') return 'Paste the CSV text, including the header row.';
  if (text.length > MAX_IMPORT_CHARS) {
    return 'That text is larger than 512 KB. Split it and import the parts.';
  }
  if (text.includes('\u0000'))
    return 'That is not CSV text. Export a .csv file from a spreadsheet.';
  return null;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

export function reviewHeadline(c: ImportReview['counts']): string {
  if (c.read === 0) return 'No data rows were found under the header.';
  return `${plural(c.read, 'row')} read: ${String(c.ready)} ready, ${String(c.incomplete)} incomplete, ${String(c.invalid)} will be skipped.`;
}

/** Whether "Import" may be offered: something importable and every required column mapped. */
export function canCommit(r: ImportReview): boolean {
  return r.missingRequired.length === 0 && r.counts.ready + r.counts.incomplete > 0;
}

export function commitLabel(r: ImportReview): string {
  const n = r.counts.ready + r.counts.incomplete;
  return `Import ${plural(n, 'row')} as Drafts`;
}

export function resultSummary(r: ImportResult): string {
  const parts = [`${plural(r.created.length, 'Draft')} created`];
  if (r.alreadyImported > 0) parts.push(`${String(r.alreadyImported)} already imported earlier`);
  if (r.skipped > 0) parts.push(`${plural(r.skipped, 'row')} skipped`);
  return `${parts.join(', ')}. Nothing is active or evaluated until you activate it.`;
}

export const ROW_RESULT: Readonly<
  Record<
    RowResult,
    { label: string; appearance: 'success' | 'inprogress' | 'removed'; glyph: string }
  >
> = {
  READY: { label: 'Ready', appearance: 'success', glyph: 'check-circle' },
  INCOMPLETE: { label: 'Incomplete', appearance: 'inprogress', glyph: 'warning' },
  INVALID: { label: 'Skipped', appearance: 'removed', glyph: 'error' },
};
