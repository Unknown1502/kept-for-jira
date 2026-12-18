import { createDraft } from '../domain/commitments/commitment.rules';
import { parseDateOnly } from '../domain/shared/dates';
import type { IsoInstant } from '../domain/shared/dates';
import { validationError } from '../domain/shared/domain-error';
import type { DomainError } from '../domain/shared/domain-error';
import { sha256Hex } from '../domain/shared/hash';
import { deterministicUuid } from '../domain/shared/ids';
import { currencyExponent } from '../domain/shared/money';
import { err, ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getDisplaySettings } from './display-settings';
import type { Caller, Deps } from './ports';
import { allocateReference } from './references';
import { persistChange, requireEditor } from './support';

/**
 * CSV import (handoff S18). Five steps in the UI: file, mapping, review, confirm, done. The server
 * re-parses and re-validates on confirm and never trusts the review the browser shows. Every row
 * becomes a DRAFT: nothing is activated or evaluated until an editor activates it.
 */
export const MAX_CSV_CHARS = 512 * 1024;
export const MAX_ROWS = 500;

export type ImportField =
  'customerName' | 'title' | 'dueDate' | 'arr' | 'consequence' | 'ownerAccountId' | 'graceDays';

export const IMPORT_FIELDS: readonly {
  readonly field: ImportField;
  readonly label: string;
  readonly required: boolean;
  readonly aliases: readonly string[];
}[] = [
  {
    field: 'customerName',
    label: 'Customer',
    required: true,
    aliases: ['customer', 'customer name', 'account', 'client'],
  },
  {
    field: 'title',
    label: 'Promise',
    required: true,
    aliases: ['promise', 'commitment', 'title', 'deliverable'],
  },
  {
    field: 'dueDate',
    label: 'Contract date',
    required: true,
    aliases: ['contract date', 'due date', 'promised date', 'date'],
  },
  {
    field: 'arr',
    label: 'ARR (USD)',
    required: false,
    aliases: ['arr', 'arr (usd)', 'arr usd', 'annual recurring revenue'],
  },
  {
    field: 'consequence',
    label: 'Business consequence',
    required: false,
    aliases: ['consequence', 'business consequence', 'penalty'],
  },
  {
    field: 'ownerAccountId',
    label: 'Owner',
    required: false,
    aliases: ['owner', 'owner account id', 'accountable owner'],
  },
  { field: 'graceDays', label: 'Grace days', required: false, aliases: ['grace days', 'grace'] },
];

export type Mapping = Readonly<Partial<Record<ImportField, number>>>;

/** RFC 4180-style parsing: quoted fields, doubled quotes, CR/LF line ends. Pure. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function normaliseHeader(h: string): string {
  // Spreadsheet exports often start with a UTF-8 byte-order mark.
  return h
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/** Columns whose names match a field (or one of its aliases) map automatically. */
export function autoMap(headers: readonly string[]): Mapping {
  const out: Partial<Record<ImportField, number>> = {};
  headers.forEach((h, index) => {
    const name = normaliseHeader(h);
    const match = IMPORT_FIELDS.find(
      (f) => f.aliases.includes(name) || f.label.toLowerCase() === name,
    );
    if (match !== undefined && out[match.field] === undefined) out[match.field] = index;
  });
  return out;
}

/**
 * What is odd about the heading row: repeated headings, two headings that mean the same field,
 * columns Kept does not import, and blank headings. The automatic mapping always uses the first
 * match; these say so out loud instead of leaving it to be noticed.
 */
export function inspectHeaders(headers: readonly string[]): HeaderIssue[] {
  const issues: HeaderIssue[] = [];
  const seenName = new Map<string, number>();
  const fieldColumns = new Map<ImportField, string[]>();
  headers.forEach((raw, index) => {
    const name = normaliseHeader(raw);
    const shown = raw.replace(/^\uFEFF/, '').trim();
    if (name.length === 0) {
      issues.push({
        kind: 'BLANK_HEADING',
        message: `Column ${String(index + 1)} has no heading. It is not imported unless you map it.`,
      });
      return;
    }
    const first = seenName.get(name);
    if (first !== undefined) {
      issues.push({
        kind: 'DUPLICATE_HEADING',
        message: `“${shown}” is a heading in columns ${String(first + 1)} and ${String(index + 1)}. Automatic mapping uses column ${String(first + 1)}.`,
      });
      return;
    }
    seenName.set(name, index);
    const match = IMPORT_FIELDS.find(
      (f) => f.aliases.includes(name) || f.label.toLowerCase() === name,
    );
    if (match === undefined) {
      issues.push({
        kind: 'UNRECOGNISED',
        message: `“${shown}” is not a Kept field, so it is not imported.`,
      });
      return;
    }
    fieldColumns.set(match.field, [...(fieldColumns.get(match.field) ?? []), shown]);
  });
  for (const [field, names] of fieldColumns) {
    if (names.length < 2) continue;
    const label = IMPORT_FIELDS.find((f) => f.field === field)?.label ?? field;
    issues.push({
      kind: 'DUPLICATE_FIELD',
      message: `${names.map((n) => `“${n}”`).join(' and ')} both look like ${label}. Automatic mapping uses “${names[0] ?? ''}”.`,
    });
  }
  return issues;
}

export type RowResult = 'READY' | 'INCOMPLETE' | 'INVALID';

export interface ReviewedRow {
  /** Spreadsheet row number (the header is row 1). */
  readonly row: number;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: string;
  readonly arr: string;
  readonly result: RowResult;
  readonly messages: readonly string[];
}

export type HeaderIssueKind =
  'DUPLICATE_HEADING' | 'DUPLICATE_FIELD' | 'UNRECOGNISED' | 'BLANK_HEADING';

/** A fact about the file's heading row. Never blocks by itself; the mapping step resolves it. */
export interface HeaderIssue {
  readonly kind: HeaderIssueKind;
  readonly message: string;
}

export interface ImportReview {
  readonly headers: readonly string[];
  readonly headerIssues: readonly HeaderIssue[];
  readonly mapping: Mapping;
  readonly missingRequired: readonly string[];
  readonly rows: readonly ReviewedRow[];
  readonly counts: {
    readonly read: number;
    readonly ready: number;
    readonly incomplete: number;
    readonly invalid: number;
  };
}

interface Candidate {
  readonly row: number;
  readonly customerName: string;
  readonly title: string;
  readonly dueDate: string;
  readonly arrMinor: number | null;
  readonly consequence: string | null;
  readonly owner: string | null;
  readonly graceDays: number;
  readonly result: RowResult;
}

function cell(r: readonly string[], index: number | undefined): string {
  return index === undefined ? '' : (r[index] ?? '').trim();
}

/** Placeholder identity for the review's dry run of the domain rules (never persisted). */
const DRY_RUN_ID = '00000000-0000-4000-8000-000000000000';
const DRY_RUN_ACTOR = 'system:csv-import';

/** The domain's own words for a refused field, turned into the import's column language. */
function domainMessage(e: DomainError): string {
  switch (e.field) {
    case 'ownerAccountId':
      return 'Owner must be a Jira account id.';
    case 'graceDays':
      return 'Grace days must be a whole number from 0 to 365.';
    case 'dueDate':
      return 'Contract date must be between Jan 1, 2000 and Dec 31, 2100.';
    case 'customerName':
      return 'Customer is too long.';
    case 'title':
      return 'Promise is too long.';
    case 'consequence':
      return 'Consequence is too long.';
    default:
      return 'This row breaks a commitment rule.';
  }
}

function review(
  text: unknown,
  mappingIn: unknown,
  existing: ReadonlySet<string>,
  currency: string,
  now: IsoInstant,
): Result<{ review: ImportReview; candidates: Candidate[] }> {
  if (typeof text !== 'string' || text.length === 0)
    return err(validationError('file', 'Choose a .csv file exported from a spreadsheet.'));
  if (text.length > MAX_CSV_CHARS)
    return err(
      validationError('file', 'That file is larger than 512 KB. Split it and import the parts.'),
    );
  if (text.includes('\u0000'))
    return err(
      validationError(
        'file',
        'That is not a CSV file. Choose a .csv file exported from a spreadsheet.',
      ),
    );
  // A byte-order mark in front of a quoted first heading would otherwise defeat the quoting.
  const table = parseCsv(text.startsWith('\uFEFF') ? text.slice(1) : text);
  const [header, ...body] = table;
  if (header === undefined || header.length < 2)
    return err(
      validationError(
        'file',
        'That is not a CSV file. Choose a .csv file exported from a spreadsheet.',
      ),
    );
  if (body.length > MAX_ROWS)
    return err(validationError('file', `Import at most ${String(MAX_ROWS)} rows at a time.`));

  // The user's mapping wins over the automatic one; null means "do not import this field".
  const auto = autoMap(header);
  const overrides: Readonly<Record<string, unknown>> =
    typeof mappingIn === 'object' && mappingIn !== null
      ? (mappingIn as Record<string, unknown>)
      : {};
  const mapping: Partial<Record<ImportField, number>> = {};
  for (const f of IMPORT_FIELDS) {
    const v = overrides[f.field];
    if (v === null) continue;
    const chosen =
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < header.length
        ? v
        : auto[f.field];
    if (chosen !== undefined) mapping[f.field] = chosen;
  }
  const missingRequired = IMPORT_FIELDS.filter(
    (f) => f.required && mapping[f.field] === undefined,
  ).map((f) => f.label);

  const exponent = currencyExponent(currency);
  const unitName = currency === 'USD' ? 'US dollars' : currency;
  const seen = new Map<string, number>();
  const rows: ReviewedRow[] = [];
  const candidates: Candidate[] = [];
  body.forEach((r, i) => {
    const rowNo = i + 2;
    const customerName = cell(r, mapping.customerName);
    const title = cell(r, mapping.title);
    const dueRaw = cell(r, mapping.dueDate);
    const arrRaw = cell(r, mapping.arr);
    const consequence = cell(r, mapping.consequence);
    const owner = cell(r, mapping.ownerAccountId);
    const graceRaw = cell(r, mapping.graceDays);
    const invalid: string[] = [];
    const incomplete: string[] = [];
    // Extra cells almost always mean an unquoted comma: reading on would shift every later column.
    if (r.length > header.length)
      invalid.push(
        `This row has ${String(r.length)} cells but the file has ${String(header.length)} columns. Check for an unquoted comma.`,
      );
    if (customerName.length === 0) invalid.push('Customer is required.');
    if (title.length === 0) invalid.push('Promise is required.');
    let dueDate = '';
    if (dueRaw.length === 0) invalid.push('Contract date is required.');
    else {
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) ? parseDateOnly(dueRaw) : null;
      if (parsed?.ok === true) dueDate = parsed.value;
      else invalid.push(`Contract date must be YYYY-MM-DD. Found “${dueRaw.slice(0, 40)}”.`);
    }
    let arrMinor: number | null = null;
    // Blank means "not recorded" (shown as Not set), never zero.
    if (arrRaw.length === 0) incomplete.push('ARR is blank. It imports as not set.');
    else {
      const digits = arrRaw.replace(/^\$/, '').replace(/,/g, '');
      // Whole units of the installation currency, scaled by its own exponent (JPY 0, USD 2).
      const minor = /^\d{1,13}$/.test(digits) ? Number(digits) * 10 ** exponent : NaN;
      if (Number.isSafeInteger(minor)) arrMinor = minor;
      else
        invalid.push(`ARR must be a whole number in ${unitName}. Found “${arrRaw.slice(0, 40)}”.`);
    }
    if (consequence.length === 0) incomplete.push('Consequence is blank.');
    if (owner.length === 0)
      incomplete.push('Owner is blank. You are recorded as the owner until someone changes it.');
    let graceDays = 0;
    if (graceRaw.length > 0) {
      if (/^\d{1,3}$/.test(graceRaw)) graceDays = Number(graceRaw);
      else invalid.push(`Grace days must be a whole number. Found “${graceRaw.slice(0, 20)}”.`);
    }
    // Run the domain's own rules now, so a row the review calls ready cannot fail at import.
    if (invalid.length === 0) {
      const dry = createDraft(
        {
          customerName,
          title,
          dueDate,
          graceDays,
          arr: arrMinor,
          consequence: consequence.length === 0 ? null : consequence,
          ownerAccountId: owner.length === 0 ? DRY_RUN_ACTOR : owner,
        },
        { id: DRY_RUN_ID, now, actor: DRY_RUN_ACTOR, isSynthetic: false },
      );
      if (!dry.ok) invalid.push(domainMessage(dry.error));
    }
    const identity = `${customerName.toLowerCase()}|${title.toLowerCase()}|${dueDate}`;
    if (invalid.length === 0) {
      const earlier = seen.get(identity);
      if (earlier !== undefined) invalid.push(`Duplicate of row ${String(earlier)}.`);
      else if (existing.has(identity))
        invalid.push('Already in Kept with the same customer, promise and date.');
      else seen.set(identity, rowNo);
    }
    const result: RowResult =
      invalid.length > 0 ? 'INVALID' : incomplete.length > 0 ? 'INCOMPLETE' : 'READY';
    rows.push({
      row: rowNo,
      customerName,
      title,
      dueDate: dueRaw,
      arr: arrRaw.length === 0 ? 'Blank' : arrRaw,
      result,
      messages: result === 'INVALID' ? invalid : incomplete,
    });
    candidates.push({
      row: rowNo,
      customerName,
      title,
      dueDate,
      arrMinor,
      consequence: consequence.length === 0 ? null : consequence,
      owner: owner.length === 0 ? null : owner,
      graceDays,
      result,
    });
  });
  const counts = {
    read: rows.length,
    ready: rows.filter((r) => r.result === 'READY').length,
    incomplete: rows.filter((r) => r.result === 'INCOMPLETE').length,
    invalid: rows.filter((r) => r.result === 'INVALID').length,
  };
  return ok({
    review: {
      headers: header,
      headerIssues: inspectHeaders(header),
      mapping,
      missingRequired,
      rows,
      counts,
    },
    candidates,
  });
}

async function existingIdentities(deps: Deps): Promise<Set<string>> {
  const out = new Set<string>();
  for (let offset = 0; offset < 2000; offset += 200) {
    const page = await deps.commitments.list(
      {},
      { limit: 200, offset, sortBy: 'dueDate', direction: 'asc' },
    );
    for (const c of page.items)
      out.add(`${c.customerName.toLowerCase()}|${c.title.toLowerCase()}|${c.dueDate}`);
    if (page.items.length < 200) break;
  }
  return out;
}

/** Steps 1-3: read the file, map the columns, review every row. Writes nothing. */
export async function previewImport(
  deps: Deps,
  caller: Caller,
  text: unknown,
  mapping: unknown,
): Promise<Result<ImportReview>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const [existing, display] = await Promise.all([
    existingIdentities(deps),
    getDisplaySettings(deps),
  ]);
  const r = review(text, mapping, existing, display.currency, deps.clock.now());
  return r.ok ? ok(r.value.review) : r;
}

export interface ImportResult {
  readonly created: readonly string[];
  readonly skipped: number;
  readonly alreadyImported: number;
}

/**
 * Step 4: create Drafts for READY and INCOMPLETE rows, skip INVALID ones. Safe to retry: each row's
 * id is derived from the file content and row number, so re-sending the same file creates nothing
 * twice. No partial silent import: a missing required mapping refuses the whole file.
 */
export async function commitImport(
  deps: Deps,
  caller: Caller,
  text: unknown,
  mapping: unknown,
): Promise<Result<ImportResult>> {
  const allowed = await requireEditor(deps, caller);
  if (!allowed.ok) return allowed;
  const [existing, display] = await Promise.all([
    existingIdentities(deps),
    getDisplaySettings(deps),
  ]);
  const reviewed = review(text, mapping, existing, display.currency, deps.clock.now());
  if (!reviewed.ok) return reviewed;
  if (reviewed.value.review.missingRequired.length > 0) {
    return err(
      validationError(
        'mapping',
        `Map ${reviewed.value.review.missingRequired.join(', ')} before importing.`,
      ),
    );
  }
  const fileHash = sha256Hex(text as string).slice(0, 32);
  const created: string[] = [];
  let alreadyImported = 0;
  for (const c of reviewed.value.candidates) {
    if (c.result === 'INVALID') continue;
    const id = deterministicUuid(`csv-import:${fileHash}:${String(c.row)}`);
    if ((await deps.commitments.getById(id)) !== null) {
      alreadyImported += 1;
      continue;
    }
    const reference = await allocateReference(deps, caller.accountId);
    const draft = createDraft(
      {
        customerName: c.customerName,
        title: c.title,
        dueDate: c.dueDate,
        graceDays: c.graceDays,
        arr: c.arrMinor,
        consequence: c.consequence,
        ownerAccountId: c.owner ?? caller.accountId,
      },
      { id, now: deps.clock.now(), actor: caller.accountId, isSynthetic: false, reference },
    );
    if (!draft.ok) return draft;
    await persistChange(deps, {
      commitment: draft.value,
      expectedRowVersion: null,
      audit: {
        type: 'IMPORT_COMMITTED',
        actor: caller.accountId,
        before: null,
        after: { row: c.row, file: fileHash },
        correlationId: deps.ids(),
      },
    });
    created.push(reference);
  }
  return ok({ created, skipped: reviewed.value.review.counts.invalid, alreadyImported });
}
