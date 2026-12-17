import { describe, expect, it } from 'vitest';

import { getLedgerView, parseLedgerQuery } from '../../../src/application/presentation/ledger-view';
import type { LedgerView } from '../../../src/application/presentation/ledger-view';
import { SETTING_KEYS } from '../../../src/application/support';
import { makeWorld } from '../../helpers/fakes';
import { activeLinkedCommitment, EDITOR } from '../../helpers/scenario';
import { createDemoWorld, DEMO, demoAtStep } from '../../helpers/demo-world';

const ED: { accountId: string } = { accountId: DEMO.editor };
const VIEWER = { accountId: DEMO.viewer };

const said = (v: LedgerView): string => v.sentence.map((p) => p.text).join('');

async function view(
  d: { world: { deps: Parameters<typeof getLedgerView>[0] } },
  who = ED,
  query: unknown = {},
): Promise<LedgerView> {
  const r = await getLedgerView(d.world.deps, who, query);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

describe('ledger summary sentence and rows (demo step 1, editor)', () => {
  it('states recorded ARR without a total of exposure, and counts what needs attention', async () => {
    const v = await view(await createDemoWorld());
    expect(said(v)).toBe(
      '5 commitments carry $575,000 in ARR (1 without ARR recorded). 1 breached, 1 with no plan and 1 to watch.',
    );
    // Every count in the sentence is a filter link.
    expect(v.sentence.filter((p) => p.bucket !== undefined).map((p) => p.bucket)).toEqual([
      'BREACHED',
      'UNPLANNED',
      'WATCH',
    ]);
    expect(JSON.stringify(v)).not.toMatch(/exposure|exposed/i);
  });

  it('orders rows by urgency, then least slack', async () => {
    const v = await view(await createDemoWorld());
    expect(v.rows.map((r) => [r.reference, r.risk?.label, r.slack?.figure, r.arr.text])).toEqual([
      ['C-105', 'Breached', '6 days past due', '$60,000'],
      ['C-103', 'Unplanned', 'No slack', '$95,000'],
      ['C-102', 'Watch', '+5 days', 'Not in source'],
      ['C-101', 'On track', '+16 days', '$240,000'],
      ['C-104', 'On track', '+59 days', '$180,000'],
    ]);
    expect(v.rows.map((r) => r.riskNote)).toEqual([
      'Renegotiate or waive',
      'Needs a plan',
      'Under 7-day margin',
      null,
      null,
    ]);
  });

  it('missing ARR is never rendered as zero', async () => {
    const v = await view(await createDemoWorld());
    const c102 = v.rows.find((r) => r.reference === 'C-102');
    expect(c102?.arr).toEqual({ kind: 'not-in-source', text: 'Not in source' });
    expect(JSON.stringify(v.rows)).not.toContain('$0');
  });

  it('stats, chips, customers', async () => {
    const v = await view(await createDemoWorld());
    expect(v.stats).toEqual({
      fulfilledOnTime: { count: 0, refs: [] },
      missed: { count: 1, refs: ['C-105'] },
      nextContract: { date: 'Jan 31, 2027', reference: 'C-101' },
      evaluated: 'Dec 16, 2026',
    });
    expect(v.chips.map((c) => [c.bucket, c.count])).toEqual([
      ['ALL', 5],
      ['BREACHED', 1],
      ['AT_RISK', 0],
      ['WATCH', 1],
      ['UNPLANNED', 1],
      ['UNKNOWN', 0],
      ['ON_TRACK', 2],
    ]);
    // Chips pair a glyph with the word, never colour alone.
    for (const chip of v.chips.slice(1)) expect(chip.glyph).not.toBeNull();
    expect(v.customers).toEqual(['Acme Health', 'Globex Logistics', 'Initech', 'Umbrella Retail']);
    expect(v.todayLabel).toBe('Today Dec 16');
    expect(v.rows.every((r) => r.isSynthetic)).toBe(true);
  });

  it('after the version move C-101 is at risk, since today', async () => {
    const v = await view(await demoAtStep(3));
    expect(said(v)).toBe(
      '5 commitments carry $575,000 in ARR (1 without ARR recorded). 1 breached, 1 at risk, 1 with no plan and 1 to watch.',
    );
    const c101 = v.rows.find((r) => r.reference === 'C-101');
    expect(c101).toMatchObject({
      bucket: 'AT_RISK',
      riskNote: 'Since Dec 16',
      slack: { figure: '−12 days', words: '12 days late' },
      forecast: { date: 'Feb 12, 2027', source: 'Version 4.2 · Feb 12' },
    });
    expect(c101?.deltaName).toBe(
      'The forecast, Feb 12, 2027, is 12 days after the promised Jan 31, 2027.',
    );
    expect(v.rows.find((r) => r.reference === 'C-104')?.slack?.figure).toBe('+31 days');
  });

  it('every row shares one calendar axis, and each timeline uses it', async () => {
    const v = await view(await createDemoWorld());
    expect(v.axis.start).toBe('2026-12-01');
    for (const r of v.rows) expect(r.timeline?.axis).toEqual(v.axis);
  });
});

describe('ARR is editor-only (security boundary)', () => {
  it('a viewer gets "Restricted" cells, no amounts, and a sentence without ARR', async () => {
    const v = await view(await createDemoWorld(), VIEWER);
    expect(v.canEdit).toBe(false);
    expect(v.arrVisible).toBe(false);
    expect(said(v)).toBe('5 commitments. 1 breached, 1 with no plan and 1 to watch.');
    expect(v.rows.map((r) => r.arr)).toEqual(
      v.rows.map(() => ({ kind: 'restricted', text: 'Restricted' })),
    );
    const wire = JSON.stringify(v);
    for (const banned of [
      '24000000',
      '18000000',
      '9500000',
      '6000000',
      '575,000',
      '240,000',
      '"minor"',
    ])
      expect(wire).not.toContain(banned);
  });

  it('sorting by ARR reveals nothing to a viewer: the order is the neutral contract-date order', async () => {
    const d = await createDemoWorld();
    const byArr = await view(d, VIEWER, { sort: 'arr', direction: 'desc' });
    const byArrAsc = await view(d, VIEWER, { sort: 'arr', direction: 'asc' });
    const neutral = await view(d, VIEWER, { sort: 'contractDate' });
    const refs = (v: LedgerView) => v.rows.map((r) => r.reference);
    expect(refs(byArr)).toEqual(refs(neutral));
    expect(refs(byArrAsc)).toEqual(refs(neutral));
    // For an editor the same sort does order by the recorded amounts, missing last.
    const editor = await view(d, ED, { sort: 'arr', direction: 'desc' });
    expect(refs(editor)).toEqual(['C-101', 'C-104', 'C-103', 'C-105', 'C-102']);
  });

  it('fails closed: an editor-check failure gives the viewer shape', async () => {
    const d = await createDemoWorld();
    d.world.behaviour.editorCheckThrows = true;
    const v = await view(d, ED);
    expect(v.arrVisible).toBe(false);
    expect(JSON.stringify(v)).not.toContain('240,000');
  });
});

describe('query parsing (untrusted payload)', () => {
  it('falls back to defaults for anything unknown', () => {
    const defaults = {
      bucket: 'ALL',
      search: '',
      customer: null,
      due: 'ANY',
      linked: 'ANY',
      owner: 'ANY',
      sort: 'urgency',
      direction: 'asc',
      page: 1,
    };
    for (const raw of [null, undefined, 'x', 42, [], {}])
      expect(parseLedgerQuery(raw)).toEqual(defaults);
    expect(
      parseLedgerQuery({
        bucket: '__proto__',
        search: 7,
        customer: '',
        sort: 'constructor',
        direction: 'sideways',
        page: 0,
        due: 'hasOwnProperty',
      }),
    ).toEqual(defaults);
    expect(parseLedgerQuery({ page: 1.5 }).page).toBe(1);
    expect(parseLedgerQuery({ page: '2' }).page).toBe(1);
  });

  it('keeps valid values, trimmed and bounded', () => {
    expect(
      parseLedgerQuery({
        bucket: 'WATCH',
        search: `  ${'x'.repeat(150)}  `,
        customer: 'Initech',
        due: 'NEXT_90',
        linked: 'LINKED',
        owner: 'ME',
        sort: 'slack',
        direction: 'desc',
        page: 3,
      }),
    ).toEqual({
      bucket: 'WATCH',
      search: 'x'.repeat(100),
      customer: 'Initech',
      due: 'NEXT_90',
      linked: 'LINKED',
      owner: 'ME',
      sort: 'slack',
      direction: 'desc',
      page: 3,
    });
  });
});

describe('filters, search and paging', () => {
  it('filters by bucket and customer, and searches titles, customers, references and issue keys', async () => {
    const d = await createDemoWorld();
    const refs = async (q: unknown) => (await view(d, ED, q)).rows.map((r) => r.reference);
    expect(await refs({ bucket: 'WATCH' })).toEqual(['C-102']);
    expect(await refs({ customer: 'Globex Logistics' })).toEqual(['C-102', 'C-104']);
    expect(await refs({ search: 'plat-12' })).toEqual(['C-101', 'C-104']);
    expect(await refs({ search: 'c-103' })).toEqual(['C-103']);
    expect(await refs({ search: 'INVOICING' })).toEqual(['C-103']);
    expect(await refs({ search: 'umbrella' })).toEqual(['C-105']);
    // A filter never changes the totals the sentence and chips report.
    const filtered = await view(d, ED, { bucket: 'WATCH' });
    expect(filtered.matching).toBe(1);
    expect(filtered.total).toBe(5);
    expect(filtered.chips.find((c) => c.bucket === 'WATCH')?.selected).toBe(true);
  });

  it("filters by contract date: overdue, next 30 and next 90 days from each row's own day", async () => {
    const d = await createDemoWorld();
    const refs = async (q: unknown) => (await view(d, ED, q)).rows.map((r) => r.reference);
    // Demo day Dec 16, 2026: C-105 was due Dec 10; the rest fall 46 to 89 days out.
    expect(await refs({ due: 'OVERDUE' })).toEqual(['C-105']);
    expect(await refs({ due: 'NEXT_30' })).toEqual([]);
    expect(await refs({ due: 'NEXT_90' })).toEqual(['C-103', 'C-102', 'C-101', 'C-104']);
    const combined = await view(d, ED, { due: 'NEXT_90', customer: 'Globex Logistics' });
    expect(combined.rows.map((r) => r.reference)).toEqual(['C-102', 'C-104']);
    // The date filter never changes the totals or the chip counts.
    expect(combined.total).toBe(5);
    expect(combined.chips.find((c) => c.bucket === 'ALL')?.count).toBe(5);
  });

  it('clamps a page past the end to the last page', async () => {
    const v = await view(await createDemoWorld(), ED, { page: 99 });
    expect(v.page).toBe(1);
    expect(v.pageCount).toBe(1);
    expect(v.query.page).toBe(1);
    expect(v.rows).toHaveLength(5);
    // The UI shows the range from the server's own page size, never a copy of it.
    expect(v.pageSize).toBe(25);
  });
});

describe('edge states', () => {
  it('an empty ledger says so', async () => {
    const world = makeWorld();
    const r = await getLedgerView(world.deps, EDITOR, {});
    if (!r.ok) throw new Error(r.error.message);
    expect(said(r.value)).toBe('No commitments yet.');
    expect(r.value.rows).toEqual([]);
    expect(r.value.stats.evaluated).toBeNull();
  });

  it('one commitment carries, and no recorded ARR is never "$0"', async () => {
    const one = await activeLinkedCommitment();
    const r1 = await getLedgerView(one.world.deps, EDITOR, {});
    if (!r1.ok) throw new Error(r1.error.message);
    expect(said(r1.value)).toMatch(/^1 commitment carries \$240,000 in ARR\./);

    const none = await activeLinkedCommitment({ arr: null });
    const r2 = await getLedgerView(none.world.deps, EDITOR, {});
    if (!r2.ok) throw new Error(r2.error.message);
    expect(said(r2.value)).toMatch(/^1 commitment, none with ARR recorded\./);
    expect(said(r2.value)).not.toContain('$0');
    // A real (non-demo) record without ARR says "Not set", not "Not in source".
    expect(r2.value.rows[0]?.arr).toEqual({ kind: 'not-set', text: 'Not set' });
  });

  it('the watch note follows the configured risk margin', async () => {
    const d = await createDemoWorld();
    d.world.settings.set(SETTING_KEYS.riskMarginDays, '10');
    const v = await view(d);
    expect(v.rows.find((r) => r.reference === 'C-102')?.riskNote).toBe('Under 10-day margin');
  });

  it('when Jira is down every linked promise is Unknown, never on track, and says what it last knew', async () => {
    const { simulateJiraUnavailable } = await import('../../helpers/demo-world');
    const d = await createDemoWorld();
    await simulateJiraUnavailable(d, true);
    const v = await view(d);
    const c101 = v.rows.find((r) => r.reference === 'C-101');
    expect(c101).toMatchObject({
      bucket: 'UNKNOWN',
      riskNote: 'Last known: On track',
      forecast: { date: 'Unknown' },
      slack: { figure: 'No slack' },
    });
    expect(v.rows.filter((r) => r.bucket === 'ON_TRACK')).toEqual([]);
  });

  it('after fulfilment the promise counts as kept on time', async () => {
    const v = await view(await demoAtStep(9));
    expect(v.stats.fulfilledOnTime).toEqual({ count: 1, refs: ['C-102'] });
    const c102 = v.rows.find((r) => r.reference === 'C-102');
    expect(c102).toMatchObject({
      bucket: 'FULFILLED',
      risk: null,
      forecast: { date: 'Dec 16, 2026' },
      slack: { figure: '+61 days', words: 'Delivered 61 days before the date' },
    });
    expect(v.chips.map((c) => c.bucket)).toContain('FULFILLED');
  });
});

describe('the four state dimensions per row (Horizon Matrix chips)', () => {
  it('carries Jira key and status words, and no acceptance before delivery', async () => {
    const v = await view(await createDemoWorld());
    const by = (ref: string) => v.rows.find((r) => r.reference === ref);
    expect(by('C-105')?.jira).toEqual([{ key: 'PLAT-31', status: 'In Progress' }]);
    expect(by('C-103')?.jira).toEqual([]);
    // Jira's own status words only where Jira gave them; a key without one stays a bare key.
    expect(by('C-101')?.jira.map((j) => j.key)).toEqual(['PLAT-12']);
    for (const r of v.rows) expect(r.acceptance).toBe('Not requested');
  });

  it('shows Awaiting response once delivery is detected, and Accepted after the customer confirms', async () => {
    const delivered = await view(await demoAtStep(7));
    expect(delivered.rows.find((r) => r.reference === 'C-102')?.acceptance).toBe(
      'Awaiting response',
    );
    const fulfilled = await view(await demoAtStep(9));
    expect(fulfilled.rows.find((r) => r.reference === 'C-102')?.acceptance).toBe('Accepted');
  });

  it('keeps the keys and says nothing of status when Jira cannot be read', async () => {
    const d = await createDemoWorld();
    d.world.deps.facts.read = () => Promise.reject(new Error('Jira down'));
    const v = await view(d);
    const c105 = v.rows.find((r) => r.reference === 'C-105');
    expect(c105?.jira).toEqual([{ key: 'PLAT-31', status: null }]);
  });

  it('a viewer gets the same dimensions and still no ARR value', async () => {
    const v = await view(await createDemoWorld(), VIEWER);
    expect(v.rows.every((r) => r.arr.kind !== 'value')).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/\$\d/);
  });
});

describe('ledger filters by linked Jira work and by owner', () => {
  const refs = (v: LedgerView): string[] => v.rows.map((r) => r.reference).sort();

  it('splits the ledger exactly into linked and unlinked, and ANY returns both', async () => {
    const d = await createDemoWorld();
    const all = await view(d);
    const linked = await view(d, ED, { linked: 'LINKED' });
    const unlinked = await view(d, ED, { linked: 'UNLINKED' });
    expect(linked.rows.every((r) => r.jira.length > 0)).toBe(true);
    expect(unlinked.rows.every((r) => r.jira.length === 0)).toBe(true);
    expect([...refs(linked), ...refs(unlinked)].sort()).toEqual(refs(all));
    expect(unlinked.rows.length).toBeGreaterThan(0);
    expect(linked.rows.length).toBeGreaterThan(0);
  });

  it('owner ME keeps only what the caller owns; a caller who owns nothing sees none', async () => {
    const d = await createDemoWorld();
    const mine = await view(d, { accountId: DEMO.acmeCsm }, { owner: 'ME' });
    expect(refs(mine)).toEqual(['C-101']);
    const nobody = await view(d, ED, { owner: 'ME' });
    expect(nobody.rows).toEqual([]);
    expect(nobody.matching).toBe(0);
    expect(nobody.total).toBe(5);
  });

  it('sorts by forecast date and by recent change, in both directions', async () => {
    const d = await createDemoWorld();
    const asc = await view(d, ED, { sort: 'forecastDate', direction: 'asc' });
    const desc = await view(d, ED, { sort: 'forecastDate', direction: 'desc' });
    expect(refs(asc)).toEqual(refs(desc));
    // No forecast yet counts as most urgent, so it comes first ascending; the latest forecast last.
    expect(asc.rows.slice(0, 2).map((r) => r.forecast.date)).toEqual([
      'No forecast',
      'No forecast',
    ]);
    expect(asc.rows.at(-1)?.reference).toBe('C-102');
    expect(desc.rows[0]?.reference).toBe('C-102');
    const updated = await view(d, ED, { sort: 'updated', direction: 'desc' });
    expect(updated.rows).toHaveLength(5);
  });

  it('rejects unknown linked, owner and sort values by falling back to the defaults', () => {
    const q = parseLedgerQuery({ linked: 'maybe', owner: 'SOMEONE', sort: 'owner' });
    expect(q).toMatchObject({ linked: 'ANY', owner: 'ANY', sort: 'urgency' });
    expect(parseLedgerQuery({ linked: 'UNLINKED', owner: 'ME', sort: 'updated' })).toMatchObject({
      linked: 'UNLINKED',
      owner: 'ME',
      sort: 'updated',
    });
  });
});
