import type { DateOnly } from '../domain/shared/dates';
import { currencyExponent } from '../domain/shared/money';
import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import type { Caller, Deps } from './ports';
import { selectLedgerRows } from './presentation/ledger-view';
import { dayOf, deliveredOn } from './presentation/portfolio';
import { BUCKET_LABEL } from './presentation/status';
import { commitmentReference } from './views';

/** The most rows one export carries. A larger ledger reports `truncated` rather than guessing. */
export const EXPORT_MAX_ROWS = 1000;

/** First characters a spreadsheet may read as a formula (OWASP CSV injection list). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell. Text that could be read as a formula gets a leading apostrophe so a hostile
 * promise title cannot run in the spreadsheet that opens the file; then RFC 4180 quoting.
 */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Numbers are written as numbers (a negative slack is not a formula), text goes through csvCell. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * The owner column exists only in an editor's file: the id is what the CSV import reads back to set
 * an owner, and only editors can import. A viewer sees owners by name in the ledger and has no use
 * for the raw account id.
 */
const OWNER_COLUMN = 'Owner account id';

const BASE_HEADER = [
  'Reference',
  'Customer',
  'Promise',
  'Contract date',
  'Grace days',
  'Status',
  'Forecast date',
  'Slack days',
  'Last evaluated',
  'Consequence',
  'Linked issues',
] as const;

export interface LedgerExport {
  readonly filename: string;
  readonly csv: string;
  readonly rowCount: number;
  readonly includesArr: boolean;
  /** More commitments matched than the export carries, or the ledger itself was cut off. */
  readonly truncated: boolean;
}

/** Whole units of the installation currency as a plain decimal. Never produces 0 for "not set". */
function arrDecimal(minor: number, currency: string): string {
  const exponent = currencyExponent(currency);
  const digits = String(minor).padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  return exponent === 0 ? whole : `${whole}.${digits.slice(digits.length - exponent)}`;
}

/**
 * READ ONLY. Every commitment matching the ledger's own filters, in the ledger's own order. The ARR
 * column and the owner account id column exist only when the server says the caller is an editor; a
 * viewer's file has neither. Description, source reference and customer organisation are never exported.
 */
export async function exportLedgerCsv(
  deps: Deps,
  caller: Caller,
  query: unknown,
): Promise<Result<LedgerExport>> {
  const sel = await selectLedgerRows(deps, caller, query);
  const rows = sel.rows.slice(0, EXPORT_MAX_ROWS);
  const header: string[] = sel.editor
    ? [...BASE_HEADER.slice(0, 9), OWNER_COLUMN, ...BASE_HEADER.slice(9), `ARR (${sel.currency})`]
    : [...BASE_HEADER];
  const body = rows.map((r) => {
    const l = sel.byId.get(r.id);
    const c = l?.commitment;
    const status = l?.latest?.status ?? 'UNKNOWN';
    const forecast =
      l === undefined ||
      c === undefined ||
      c.lifecycleState === 'DRAFT' ||
      c.lifecycleState === 'WAIVED'
        ? ''
        : status === 'UNKNOWN'
          ? ''
          : (deliveredOn(l) ?? l.latest?.forecastDate ?? '');
    const line: string[] = [
      commitmentReference(r.id, c?.reference ?? null),
      r.customerName,
      r.title,
      c?.dueDate ?? '',
      String(c?.graceDays ?? 0),
      BUCKET_LABEL[r.bucket],
      forecast,
      c?.lifecycleState === 'ACTIVE' && l?.latest?.slackDays != null
        ? String(l.latest.slackDays)
        : '',
      l?.latest == null ? '' : dayOf(l.latest.computedAt, sel.timeZone),
      ...(sel.editor ? [c?.ownerAccountId ?? ''] : []),
      c?.consequence ?? '',
      (l?.links ?? []).map((k) => k.issueKey).join(' '),
    ];
    if (sel.editor) line.push(c?.arr == null ? '' : arrDecimal(c.arr, sel.currency));
    return line;
  });
  deps.logger.info('export.ledger', { rows: rows.length, includesArr: sel.editor });
  const day: DateOnly = sel.today;
  return ok({
    filename: `kept-ledger-${day}.csv`,
    csv: toCsv([header, ...body]),
    rowCount: rows.length,
    includesArr: sel.editor,
    truncated: sel.rows.length > EXPORT_MAX_ROWS || sel.truncated,
  });
}
