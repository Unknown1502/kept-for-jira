import { describe, expect, it } from 'vitest';

import {
  autoMap,
  IMPORT_FIELDS,
  inspectHeaders,
  MAX_CSV_CHARS,
  parseCsv,
} from '../../../src/application/csv-import';
import type { ImportReview } from '../../../src/application/csv-import';
import type { PickedFile } from '../../../src/frontend/import-view';
import {
  canCommit,
  choicesFromReview,
  columnOptions,
  commitLabel,
  IMPORT_COLUMNS,
  mappingPayload,
  decodePickedFile,
  IMPORT_TEMPLATE_FILENAME,
  importTemplateCsv,
  MAX_IMPORT_CHARS,
  NOT_IMPORTED,
  pasteProblem,
  resultSummary,
  reviewHeadline,
  ROW_RESULT,
} from '../../../src/frontend/import-view';

const review = (over: Partial<ImportReview> = {}): ImportReview => ({
  headers: ['Customer', 'Promise', 'Date'],
  headerIssues: [],
  mapping: { customerName: 0, title: 1, dueDate: 2 },
  missingRequired: [],
  rows: [],
  counts: { read: 4, ready: 2, incomplete: 1, invalid: 1 },
  ...over,
});

describe('import screen stays in step with the server', () => {
  it('lists the same fields, labels and required flags as the server', () => {
    expect(IMPORT_COLUMNS).toEqual(
      IMPORT_FIELDS.map((f) => ({ field: f.field, label: f.label, required: f.required })),
    );
  });
  it('uses the same size limit', () => {
    expect(MAX_IMPORT_CHARS).toBe(MAX_CSV_CHARS);
  });
});

describe('column mapping', () => {
  it('offers every header plus "Do not import", naming unnamed columns', () => {
    expect(columnOptions(['Customer', ' '])).toEqual([
      { label: 'Do not import', value: '' },
      { label: 'Customer', value: '0' },
      { label: 'Column 2 (no heading)', value: '1' },
    ]);
  });
  it('starts from the automatic mapping and leaves unmapped fields as not imported', () => {
    const c = choicesFromReview({ customerName: 0, dueDate: 2 });
    expect(c.customerName).toBe('0');
    expect(c.title).toBe(NOT_IMPORTED);
    expect(c.arr).toBe(NOT_IMPORTED);
  });
  it('sends a column number, or null for a field that is not imported', () => {
    expect(mappingPayload({ customerName: '0', arr: NOT_IMPORTED, title: '3' })).toEqual({
      customerName: 0,
      arr: null,
      title: 3,
    });
  });
});

describe('pasted text is checked early', () => {
  it('refuses empty, oversized and binary text', () => {
    expect(pasteProblem('  ')).toBe('Paste the CSV text, including the header row.');
    expect(pasteProblem('a'.repeat(MAX_IMPORT_CHARS + 1))).toBe(
      'That text is larger than 512 KB. Split it and import the parts.',
    );
    expect(pasteProblem('a,b\u0000')).toBe(
      'That is not CSV text. Export a .csv file from a spreadsheet.',
    );
    expect(pasteProblem('Customer,Promise\nAcme,SSO')).toBeNull();
  });
});

describe('review wording', () => {
  it('states the counts', () => {
    expect(reviewHeadline(review().counts)).toBe(
      '4 rows read: 2 ready, 1 incomplete, 1 will be skipped.',
    );
    expect(reviewHeadline({ read: 1, ready: 1, incomplete: 0, invalid: 0 })).toBe(
      '1 row read: 1 ready, 0 incomplete, 0 will be skipped.',
    );
    expect(reviewHeadline({ read: 0, ready: 0, incomplete: 0, invalid: 0 })).toBe(
      'No data rows were found under the header.',
    );
  });
  it('allows the import only with every required column mapped and something to import', () => {
    expect(canCommit(review())).toBe(true);
    expect(canCommit(review({ missingRequired: ['Contract date'] }))).toBe(false);
    expect(canCommit(review({ counts: { read: 2, ready: 0, incomplete: 0, invalid: 2 } }))).toBe(
      false,
    );
    expect(commitLabel(review())).toBe('Import 3 rows as Drafts');
  });
  it('summarises the result and says nothing is active yet', () => {
    expect(resultSummary({ created: ['a', 'b'], skipped: 1, alreadyImported: 0 })).toBe(
      '2 Drafts created, 1 row skipped. Nothing is active or evaluated until you activate it.',
    );
    expect(resultSummary({ created: [], skipped: 0, alreadyImported: 3 })).toBe(
      '0 Drafts created, 3 already imported earlier. Nothing is active or evaluated until you activate it.',
    );
  });
  it('gives every row result a word and a glyph, and never green for a skipped row', () => {
    expect(ROW_RESULT.INVALID.appearance).toBe('removed');
    expect(ROW_RESULT.INCOMPLETE.appearance).not.toBe('success');
    for (const r of Object.values(ROW_RESULT)) {
      expect(r.label.length).toBeGreaterThan(0);
      expect(r.glyph.length).toBeGreaterThan(0);
    }
  });
});

describe('decodePickedFile (the FilePicker path)', () => {
  const csv = 'Customer,Promise,Contract date\nAcme,SSO,2027-03-31\n';
  const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
  const file = (over: Partial<PickedFile> = {}): PickedFile => ({
    name: 'promises.csv',
    size: csv.length,
    type: 'text/csv',
    data: b64(csv),
    ...over,
  });

  it('reads base64, a data: URL and plain text to the same text', () => {
    for (const data of [b64(csv), `data:text/csv;base64,${b64(csv)}`, csv]) {
      const r = decodePickedFile(file({ data }));
      expect(r).toEqual({ ok: true, text: csv });
    }
  });

  it('drops a byte-order mark and keeps non-ASCII text intact', () => {
    const text = `${String.fromCharCode(0xfeff)}Customer,Promise\nZoë,Ünïcode\n`;
    const r = decodePickedFile(file({ data: b64(text) }));
    expect(r).toEqual({ ok: true, text: 'Customer,Promise\nZoë,Ünïcode\n' });
  });

  it('refuses a file that is not CSV by name and type', () => {
    const r = decodePickedFile(file({ name: 'photo.png', type: 'image/png' }));
    expect(r.ok).toBe(false);
  });

  it('accepts a .csv whose browser type is empty', () => {
    expect(decodePickedFile(file({ type: '' })).ok).toBe(true);
  });

  it('refuses a file over the size cap without decoding it', () => {
    const r = decodePickedFile(file({ size: MAX_IMPORT_CHARS + 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('512 KB');
  });

  it('refuses an empty file and a binary one', () => {
    expect(decodePickedFile(file({ data: b64('  \n') })).ok).toBe(false);
    expect(decodePickedFile(file({ data: b64('a,b\u0000c') })).ok).toBe(false);
  });
});

describe('import template', () => {
  it('is a header row only, and the server maps every column of it automatically', () => {
    const table = parseCsv(importTemplateCsv());
    expect(table).toHaveLength(1);
    const header = table[0] ?? [];
    expect(header).toEqual(IMPORT_FIELDS.map((f) => f.label));
    expect(Object.keys(autoMap(header)).sort()).toEqual(IMPORT_FIELDS.map((f) => f.field).sort());
    expect(inspectHeaders(header)).toEqual([]);
  });

  it('has a stable file name and no data rows', () => {
    expect(IMPORT_TEMPLATE_FILENAME).toBe('kept-commitments-template.csv');
    expect(importTemplateCsv().trim().split(/\r?\n/)).toHaveLength(1);
  });
});
