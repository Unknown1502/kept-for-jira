import { describe, expect, it } from 'vitest';

import { parseCsv } from '../../../src/application/csv-import';
import { csvCell, exportLedgerCsv, toCsv } from '../../../src/application/ledger-export';
import type { LedgerExport } from '../../../src/application/ledger-export';
import { activeLinkedCommitment } from '../../helpers/scenario';
import { createDemoWorld, DEMO } from '../../helpers/demo-world';

const ED = { accountId: DEMO.editor };
const VIEWER = { accountId: DEMO.viewer };

async function exported(
  who: { accountId: string },
  query: unknown = {},
): Promise<{ out: LedgerExport; table: string[][] }> {
  const d = await createDemoWorld();
  const r = await exportLedgerCsv(d.world.deps, who, query);
  if (!r.ok) throw new Error(r.error.message);
  return { out: r.value, table: parseCsv(r.value.csv) };
}

describe('csvCell: spreadsheet formula injection and quoting', () => {
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx'])(
    'neutralises a text cell that starts with %j',
    (v) => {
      expect(csvCell(v).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );

  it('leaves ordinary text alone', () => {
    expect(csvCell('Acme Health')).toBe('Acme Health');
    expect(csvCell('2027-01-31')).toBe('2027-01-31');
    expect(csvCell('')).toBe('');
  });

  it('quotes commas, quotes, line breaks and edge spaces; doubles inner quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell(' padded')).toBe('" padded"');
  });

  it('a quoted dangerous cell stays neutralised after quoting', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
  });

  it('toCsv ends every line with CRLF and parses back unchanged', () => {
    const csv = toCsv([
      ['a', 'b'],
      ['x,y', 'z "q"'],
    ]);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(parseCsv(csv)).toEqual([
      ['a', 'b'],
      ['x,y', 'z "q"'],
    ]);
  });
});

describe('exportLedgerCsv', () => {
  it('exports every matching row with the documented columns', async () => {
    const { out, table } = await exported(ED);
    expect(out.rowCount).toBe(5);
    expect(table).toHaveLength(6);
    expect(table[0]).toEqual([
      'Reference',
      'Customer',
      'Promise',
      'Contract date',
      'Grace days',
      'Status',
      'Forecast date',
      'Slack days',
      'Last evaluated',
      'Owner account id',
      'Consequence',
      'Linked issues',
      'ARR (USD)',
    ]);
    expect(out.includesArr).toBe(true);
    expect(out.filename).toMatch(/^kept-ledger-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('a viewer gets no ARR column and no ARR figure, decided on the server', async () => {
    const { out, table } = await exported(VIEWER);
    expect(out.includesArr).toBe(false);
    expect(table[0]).not.toContain('ARR (USD)');
    expect(table[0]).toHaveLength(11);
    for (const row of table) expect(row).toHaveLength(11);
    expect(out.csv).not.toMatch(/240000|180000|95000|60000/);
    expect(out.csv.toLowerCase()).not.toContain('arr');
  });

  it('owner account ids are for the editor round trip only: a viewer never receives one (D6)', async () => {
    const editor = await exported(ED);
    const idCol = editor.table[0]?.indexOf('Owner account id') ?? -1;
    expect(idCol).toBeGreaterThan(-1);
    const ids = new Set(editor.table.slice(1).map((r) => r[idCol] ?? ''));
    expect([...ids].some((id) => id !== '')).toBe(true);
    const viewer = await exported(VIEWER);
    expect(viewer.table[0]).not.toContain('Owner account id');
    for (const id of ids) if (id !== '') expect(viewer.out.csv).not.toContain(id);
  });

  it('editor ARR is plain decimal whole units, and blank when not recorded (never 0)', async () => {
    const { table } = await exported(ED);
    const arr = new Map(table.slice(1).map((r) => [r[0], r.at(-1)]));
    expect(arr.get('C-101')).toBe('240000.00');
    expect(arr.get('C-102')).toBe('');
  });

  it('honours the same filters as the ledger', async () => {
    const { out, table } = await exported(ED, { bucket: 'BREACHED' });
    expect(out.rowCount).toBe(1);
    expect(table[1]?.[0]).toBe('C-105');
  });

  it('sorts like the ledger (most urgent first)', async () => {
    const { table } = await exported(ED);
    expect(table.slice(1).map((r) => r[0])).toEqual(['C-105', 'C-103', 'C-102', 'C-101', 'C-104']);
  });

  it('never exports fields the ledger does not show: description, source reference, customer org', async () => {
    const { out } = await exported(ED);
    for (const banned of ['description', 'sourceRef', 'customerOrgId', 'rowVersion']) {
      expect(out.csv).not.toContain(banned);
    }
  });

  it('writes nothing', async () => {
    const d = await createDemoWorld();
    const before = JSON.stringify([
      d.world.evaluations,
      [...d.world.commitments.values()],
      d.world.audit,
    ]);
    await exportLedgerCsv(d.world.deps, ED, {});
    expect(
      JSON.stringify([d.world.evaluations, [...d.world.commitments.values()], d.world.audit]),
    ).toBe(before);
  });

  it('a hostile promise title cannot become a formula in the file', async () => {
    const { world } = await activeLinkedCommitment({ title: '=HYPERLINK("http://evil","x")' });
    const r = await exportLedgerCsv(world.deps, { accountId: 'acct-editor-1' }, {});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = parseCsv(r.value.csv)[1];
    expect(row?.[2]?.startsWith("'=")).toBe(true);
  });

  it('logs only counts, never customer names, ARR or titles', async () => {
    const d = await createDemoWorld();
    await exportLedgerCsv(d.world.deps, ED, {});
    const log = JSON.stringify(d.world.logs.filter((l) => l.event === 'export.ledger'));
    expect(log).toContain('export.ledger');
    expect(log).not.toMatch(/240000|Acme|Northwind/i);
  });
});
