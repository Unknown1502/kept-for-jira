import { describe, expect, it } from 'vitest';

import {
  autoMap,
  commitImport,
  MAX_CSV_CHARS,
  MAX_ROWS,
  parseCsv,
  previewImport,
} from '../../../src/application/csv-import';
import { REFERENCE_COUNTER_KEY } from '../../../src/application/references';
import { CURRENCY_KEY } from '../../../src/application/display-settings';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { EDITOR, VIEWER } from '../../helpers/scenario';

const HEADER = 'Customer,Promise,Contract date,ARR (USD),Consequence,Owner,Grace days';

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n');
}

const READY =
  'Acme Health,Scheduled PDF reports,2027-01-31,"$240,000",Renewal at risk,acct-owner-1,0';
const NO_ARR = 'Globex Logistics,Carrier API v2,2027-03-15,,Renewal at risk,acct-owner-1,';

function snapshot(world: FakeWorld): string {
  return JSON.stringify({
    c: [...world.commitments.keys()],
    a: world.audit.length,
    p: world.pendingAudit.size,
    q: world.queued.length,
    e: world.evaluations.length,
    s: [...world.settings.entries()],
  });
}

describe('parseCsv (RFC 4180 subset)', () => {
  it('handles quoted commas, doubled quotes, CRLF and blank lines', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n\r\n,,\n1,2')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['1', '2'],
    ]);
  });

  it('keeps a quoted newline inside one field and handles a missing final newline', () => {
    expect(parseCsv('a,b\n"line 1\nline 2",z')).toEqual([
      ['a', 'b'],
      ['line 1\nline 2', 'z'],
    ]);
  });

  it('treats a quote inside an unquoted field as text', () => {
    expect(parseCsv('a,b\n5" screen,x')).toEqual([
      ['a', 'b'],
      ['5" screen', 'x'],
    ]);
  });
});

describe('autoMap', () => {
  it('matches labels and aliases regardless of case, spacing or a byte-order mark', () => {
    expect(
      autoMap(['﻿CUSTOMER', ' promise ', 'Due   Date', 'arr usd', 'Penalty', 'owner', 'grace']),
    ).toEqual({
      customerName: 0,
      title: 1,
      dueDate: 2,
      arr: 3,
      consequence: 4,
      ownerAccountId: 5,
      graceDays: 6,
    });
  });

  it('first matching column wins and unknown columns are ignored', () => {
    expect(autoMap(['Notes', 'Account', 'Customer', 'Title'])).toEqual({
      customerName: 1,
      title: 3,
    });
  });
});

describe('previewImport (steps 1-3: writes nothing)', () => {
  it('is for editors only', async () => {
    const world = makeWorld();
    const r = await previewImport(world.deps, VIEWER, csv(READY), {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('FORBIDDEN');
  });

  it('refuses files that are not usable CSV', async () => {
    const world = makeWorld();
    const big = 'a'.repeat(MAX_CSV_CHARS + 1);
    const tooMany = csv(
      ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => `C${String(i)},P,2027-01-31,,,,`),
    );
    for (const bad of ['', 42, null, big, 'a,b\n\u0000', 'onecolumn\nx', tooMany]) {
      const r = await previewImport(world.deps, EDITOR, bad, {});
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: 'VALIDATION_FAILED', field: 'file' });
    }
    // Exactly MAX_ROWS rows is allowed.
    const atLimit = csv(
      ...Array.from({ length: MAX_ROWS }, (_, i) => `C${String(i)},P,2027-01-31,,,,`),
    );
    expect((await previewImport(world.deps, EDITOR, atLimit, {})).ok).toBe(true);
  });

  it('classifies rows as ready, incomplete or invalid with reasons, and writes nothing', async () => {
    const world = makeWorld();
    const before = snapshot(world);
    const r = await previewImport(
      world.deps,
      EDITOR,
      csv(
        READY,
        NO_ARR,
        ',Missing customer,2027-01-31,1,,,',
        'Initech,Bad date,31/01/2027,1,,,',
        'Initech,Impossible date,2027-02-30,1,,,',
        'Initech,Cents,2027-02-01,240000.50,,,',
        'Initech,Negative,2027-02-01,-5,,,',
        'Initech,Bad grace,2027-02-01,1,,,many',
      ),
      {},
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(snapshot(world)).toBe(before);
    expect(r.value.missingRequired).toEqual([]);
    expect(r.value.counts).toEqual({ read: 8, ready: 1, incomplete: 1, invalid: 6 });
    const byRow = new Map(r.value.rows.map((row) => [row.row, row]));
    expect(byRow.get(2)).toMatchObject({ result: 'READY', messages: [] });
    expect(byRow.get(3)).toMatchObject({
      result: 'INCOMPLETE',
      arr: 'Blank',
      messages: ['ARR is blank. It imports as not set.'],
    });
    expect(byRow.get(4)?.messages).toContain('Customer is required.');
    expect(byRow.get(5)?.messages[0]).toMatch(/^Contract date must be YYYY-MM-DD/);
    expect(byRow.get(6)?.messages[0]).toMatch(/^Contract date must be YYYY-MM-DD/);
    expect(byRow.get(7)?.messages[0]).toMatch(/^ARR must be a whole number in US dollars/);
    expect(byRow.get(8)?.messages[0]).toMatch(/^ARR must be a whole number/);
    expect(byRow.get(9)?.messages[0]).toMatch(/^Grace days must be a whole number/);
  });

  it('a row the review calls ready never fails at import: domain rules run during review', async () => {
    const world = makeWorld();
    const longTitle = 'x'.repeat(1000);
    const r = await previewImport(
      world.deps,
      EDITOR,
      csv(
        'Initech,Too much grace,2027-02-01,1,,acct-owner-1,400',
        'Initech,Ancient,1999-12-31,1,,acct-owner-1,',
        'Initech,Far future,2101-01-01,1,,acct-owner-1,',
        'Initech,Dotted owner,2027-02-01,1,,john.doe,',
        'Initech,Email owner,2027-02-01,1,,john@example.com,',
        `Initech,${longTitle},2027-02-01,1,,acct-owner-1,`,
      ),
      {},
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.rows.map((x) => [x.result, x.messages[0]])).toEqual([
      ['INVALID', 'Grace days must be a whole number from 0 to 365.'],
      ['INVALID', 'Contract date must be between Jan 1, 2000 and Dec 31, 2100.'],
      ['INVALID', 'Contract date must be between Jan 1, 2000 and Dec 31, 2100.'],
      ['INVALID', 'Owner must be a Jira account id.'],
      ['INVALID', 'Owner must be a Jira account id.'],
      ['INVALID', 'Promise is too long.'],
    ]);
  });

  it('flags duplicates within the file and against Kept (case-insensitive)', async () => {
    const world = makeWorld();
    const first = await commitImport(world.deps, EDITOR, csv(READY), {});
    expect(first.ok).toBe(true);
    const r = await previewImport(
      world.deps,
      EDITOR,
      csv(
        'ACME HEALTH,scheduled pdf reports,2027-01-31,1,x,acct-owner-1,',
        'Initech,Same twice,2027-02-01,1,x,acct-owner-1,',
        'initech,same TWICE,2027-02-01,1,x,acct-owner-1,',
      ),
      {},
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.rows.map((x) => x.messages)).toEqual([
      ['Already in Kept with the same customer, promise and date.'],
      [],
      ['Duplicate of row 3.'],
    ]);
  });

  it('the user mapping overrides the automatic one; null unmaps; bad indexes are ignored', async () => {
    const world = makeWorld();
    const text = 'Client,Deliverable,When,Money\nAcme,Reports,2027-01-31,100';
    const auto = await previewImport(world.deps, EDITOR, text, {});
    if (!auto.ok) throw new Error(auto.error.message);
    expect(auto.value.missingRequired).toEqual(['Contract date']);
    expect(auto.value.mapping).toEqual({ customerName: 0, title: 1 });

    const mapped = await previewImport(world.deps, EDITOR, text, {
      dueDate: 2,
      arr: 3,
      title: 99, // out of range: ignored, the automatic match stays
      customerName: -1, // ignored
      consequence: 1.5, // ignored
    });
    if (!mapped.ok) throw new Error(mapped.error.message);
    expect(mapped.value.mapping).toEqual({ customerName: 0, title: 1, dueDate: 2, arr: 3 });
    expect(mapped.value.missingRequired).toEqual([]);

    const unmapped = await previewImport(world.deps, EDITOR, text, { customerName: null });
    if (!unmapped.ok) throw new Error(unmapped.error.message);
    expect(unmapped.value.missingRequired).toEqual(['Customer', 'Contract date']);
  });
});

describe('commitImport (step 4)', () => {
  it('creates Drafts for ready and incomplete rows only, with sequential references', async () => {
    const world = makeWorld();
    const r = await commitImport(
      world.deps,
      EDITOR,
      csv(READY, NO_ARR, ',No customer,2027-01-31,1,,,'),
      {},
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toEqual({ created: ['C-101', 'C-102'], skipped: 1, alreadyImported: 0 });
    const made = [...world.commitments.values()].sort((a, b) =>
      (a.reference ?? '').localeCompare(b.reference ?? ''),
    );
    expect(made.map((c) => [c.reference, c.lifecycleState, c.customerName, c.arr])).toEqual([
      ['C-101', 'DRAFT', 'Acme Health', 24_000_000],
      // Blank ARR is stored as "not recorded", never as zero.
      ['C-102', 'DRAFT', 'Globex Logistics', null],
    ]);
    expect(made.every((c) => !c.isSynthetic)).toBe(true);
    // Drafts are not evaluated or queued.
    expect(world.evaluations).toHaveLength(0);
    expect(world.queued).toHaveLength(0);
    expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe('103');
  });

  it('a blank owner makes the importing editor the owner', async () => {
    const world = makeWorld();
    await commitImport(world.deps, EDITOR, csv('Initech,No owner,2027-02-01,1,x,,'), {});
    expect([...world.commitments.values()][0]?.ownerAccountId).toBe(EDITOR.accountId);
  });

  it('audits each created row without ARR or contract text in the payload', async () => {
    const world = makeWorld();
    await commitImport(world.deps, EDITOR, csv(READY), {});
    const events = [...world.audit, ...world.pendingAudit.values()].filter(
      (a) => a.type === 'IMPORT_COMMITTED',
    );
    expect(events).toHaveLength(1);
    const payload = JSON.stringify(events[0]);
    expect(payload).not.toContain('24000000');
    expect(payload).not.toContain('240,000');
    expect(payload).not.toContain('Renewal at risk');
    expect(events[0]?.afterJson).toMatch(/"row":2/);
  });

  it('re-sending the same file creates nothing twice', async () => {
    const world = makeWorld();
    const text = csv(READY, NO_ARR);
    await commitImport(world.deps, EDITOR, text, {});
    const again = await commitImport(world.deps, EDITOR, text, {});
    // The second time every row is a duplicate of what is now in Kept.
    expect(again.ok && again.value).toEqual({ created: [], skipped: 2, alreadyImported: 0 });
    expect(world.commitments.size).toBe(2);
  });

  it('a row already imported is recognised by its id even after the draft was renamed', async () => {
    const world = makeWorld();
    const text = csv(READY, NO_ARR);
    await commitImport(world.deps, EDITOR, text, {});
    // Someone renames C-101 in Kept, so its identity no longer matches the file's row 2.
    const first = [...world.commitments.values()].find((c) => c.reference === 'C-101');
    if (first === undefined) throw new Error('missing');
    world.commitments.set(first.id, { ...first, title: 'Scheduled PDF and CSV reports' });
    const again = await commitImport(world.deps, EDITOR, text, {});
    expect(again.ok && again.value).toEqual({ created: [], skipped: 1, alreadyImported: 1 });
    expect(world.commitments.size).toBe(2);
    // No reference was spent on the row that already existed.
    expect(world.settings.get(REFERENCE_COUNTER_KEY)).toBe('103');
  });

  it('a missing required mapping refuses the whole file and writes nothing', async () => {
    const world = makeWorld();
    const before = snapshot(world);
    const r = await commitImport(world.deps, EDITOR, csv(READY), { dueDate: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: 'VALIDATION_FAILED', field: 'mapping' });
    expect(snapshot(world)).toBe(before);
  });

  it('non-editors cannot import', async () => {
    const world = makeWorld();
    const r = await commitImport(world.deps, VIEWER, csv(READY), {});
    expect(r.ok).toBe(false);
    expect(world.commitments.size).toBe(0);
  });

  it('scales ARR by the installation currency: JPY has no minor unit', async () => {
    const world = makeWorld();
    world.settings.set(CURRENCY_KEY, 'JPY');
    const r = await commitImport(
      world.deps,
      EDITOR,
      'Customer,Promise,Contract date,ARR\nNihon KK,Reports,2027-01-31,"240,000"',
      {},
    );
    expect(r.ok).toBe(true);
    expect([...world.commitments.values()][0]?.arr).toBe(240_000);

    const preview = await previewImport(
      world.deps,
      EDITOR,
      'Customer,Promise,Contract date,ARR\nNihon KK,Other,2027-01-31,12.5',
      {},
    );
    expect(preview.ok && preview.value.rows[0]?.messages[0]).toMatch(
      /^ARR must be a whole number in JPY/,
    );
  });

  it('refuses an ARR too large to store exactly', async () => {
    const world = makeWorld();
    world.settings.set(CURRENCY_KEY, 'KWD'); // exponent 3: 13 digits x 1000 exceeds 2^53
    const r = await previewImport(
      world.deps,
      EDITOR,
      'Customer,Promise,Contract date,ARR\nBig,Deal,2027-01-31,9999999999999',
      {},
    );
    expect(r.ok && r.value.rows[0]?.result).toBe('INVALID');
  });
});

describe('header checks (previewImport)', () => {
  async function headerIssues(text: string): Promise<{ kind: string; message: string }[]> {
    const world = makeWorld();
    const r = await previewImport(world.deps, EDITOR, text, {});
    if (!r.ok) throw new Error(r.error.message);
    return [...r.value.headerIssues];
  }

  it('a clean file has no header issues', async () => {
    expect(await headerIssues(csv(READY))).toEqual([]);
  });

  it('a byte-order mark is stripped from the first heading shown back to the user', async () => {
    const world = makeWorld();
    const r = await previewImport(world.deps, EDITOR, `\uFEFF${csv(READY)}`, {});
    expect(r.ok && r.value.headers[0]).toBe('Customer');
    expect(r.ok && r.value.counts.ready).toBe(1);
  });

  it('reports a heading that appears twice, and which one is used', async () => {
    const issues = await headerIssues(
      'Customer,Promise,Contract date,Customer\nAcme,Thing,2027-01-31,Other',
    );
    expect(issues.map((i) => i.kind)).toContain('DUPLICATE_HEADING');
    expect(issues.find((i) => i.kind === 'DUPLICATE_HEADING')?.message).toContain('Customer');
  });

  it('reports two different headings that both look like the same field', async () => {
    const issues = await headerIssues(
      'Customer,Promise,Contract date,Due date\nAcme,Thing,2027-01-31,2027-02-01',
    );
    const dup = issues.find((i) => i.kind === 'DUPLICATE_FIELD');
    expect(dup?.message).toContain('Contract date');
    expect(dup?.message).toContain('Due date');
  });

  it('reports columns that will not be imported, and blank headings', async () => {
    const issues = await headerIssues(
      'Customer,Promise,Contract date,Region,\nAcme,Thing,2027-01-31,EMEA,x',
    );
    expect(issues.filter((i) => i.kind === 'UNRECOGNISED').map((i) => i.message)).toEqual([
      expect.stringContaining('Region'),
    ]);
    expect(issues.some((i) => i.kind === 'BLANK_HEADING')).toBe(true);
  });

  it('a row with more cells than headings is skipped, not silently shifted', async () => {
    const world = makeWorld();
    const r = await previewImport(
      world.deps,
      EDITOR,
      `${HEADER}\nAcme Health,Reports,2027-01-31,1000,Late fee,acct-1,0,EXTRA,CELLS`,
      {},
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.rows[0]?.result).toBe('INVALID');
    expect(r.value.rows[0]?.messages.join(' ')).toMatch(/9 cells.*7 columns/);
  });

  it('a row with fewer cells than headings is still read (trailing blanks)', async () => {
    const world = makeWorld();
    const r = await previewImport(
      world.deps,
      EDITOR,
      `${HEADER}\nAcme Health,Reports,2027-01-31`,
      {},
    );
    expect(r.ok && r.value.rows[0]?.result).toBe('INCOMPLETE');
  });
});
