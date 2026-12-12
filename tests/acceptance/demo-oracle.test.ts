/**
 * The nine-step demo oracle (v2 design; research PDF pp. 40-42), run as ONE continuous world on
 * the real application code: each step acts on the state the previous step left behind, exactly
 * as the live demo does. demoAtStep() replays are used elsewhere; this file proves the sequence.
 *
 * Invariants checked at every step: a non-editor never receives an ARR amount, no response
 * carries an exposure total (U6), and an ARR that was not recorded is never rendered as $0.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { getIssueContext, simulateSlip } from '../../src/application/issue-context';
import { getCommitmentView } from '../../src/application/presentation/commitment-view';
import { getLedgerView } from '../../src/application/presentation/ledger-view';
import type { LedgerView } from '../../src/application/presentation/ledger-view';
import {
  confirmDelivery,
  getPortalAcceptance,
} from '../../src/application/presentation/portal-view';
import { getRiskQueue } from '../../src/application/presentation/risk-view';
import {
  createDemoWorld,
  DEMO,
  demoRequestKey,
  REF_ID,
  simulateResolvePlat20,
  simulateVersionMove,
  simulateWontDo,
} from '../helpers/demo-world';
import type { DemoWorld } from '../helpers/demo-world';

const ED = { accountId: DEMO.editor };
const VIEWER = { accountId: DEMO.viewer };
const CUSTOMER = { accountId: DEMO.customer };
const PLAT12 = { issueId: '10001', issueKey: 'PLAT-12' };
const PLAT20 = { issueId: '10020', issueKey: 'PLAT-20' };

/** Seeded ARR amounts, in every spelling a leak could take. */
const AMOUNTS = ['24000000', '18000000', '9500000', '6000000', '575,000', '240,000', '180,000'];

function ok<T>(r: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
const said = (v: LedgerView): string => v.sentence.map((p) => p.text).join('');
/** Dates are rendered with a no-break space between month and day (v2 content rule). */
const nb = (s: string): string =>
  s.replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d)/g, '$1 $2');

/** Runs every screen a person can open at this step and checks the cross-cutting invariants. */
async function assertInvariants(d: DemoWorld): Promise<void> {
  const deps = d.world.deps;
  const editorWire = JSON.stringify([
    await getLedgerView(deps, ED, {}),
    await getIssueContext(deps, ED, PLAT12),
    await getIssueContext(deps, ED, PLAT20),
    await getRiskQueue(deps, ED),
    await getCommitmentView(deps, ED, REF_ID('C-102')),
  ]);
  const viewerWire = JSON.stringify([
    await getLedgerView(deps, VIEWER, {}),
    await getIssueContext(deps, VIEWER, PLAT12),
    await getIssueContext(deps, VIEWER, PLAT20),
    await getRiskQueue(deps, VIEWER),
    ...(await Promise.all(
      ['C-101', 'C-102', 'C-103', 'C-104', 'C-105'].map((ref) =>
        getCommitmentView(deps, VIEWER, REF_ID(ref)),
      ),
    )),
  ]);
  for (const wire of [editorWire, viewerWire]) {
    expect(wire).not.toMatch(/"(exposure|exposedArr|exposedTotal|arrAtRisk)"/);
    // C-102 has no ARR recorded; a zero would be a fabricated amount.
    expect(wire).not.toContain('$0');
  }
  // A non-editor's only ARR-shaped field is the "Restricted" placeholder cell, with no value.
  expect(viewerWire).not.toMatch(/"(arrText|minor|arrMinor)":/);
  const arrFields = [...viewerWire.matchAll(/"arr":(\{[^}]*\}|[^,}\]]*)/g)].map((m) => m[1]);
  expect(arrFields.length).toBeGreaterThan(0);
  expect([...new Set(arrFields)]).toEqual(['{"kind":"restricted","text":"Restricted"}']);
  for (const amount of AMOUNTS) expect(viewerWire).not.toContain(amount);
}

describe('the nine-step demo, in one continuous world', () => {
  let d: DemoWorld;
  let requestKey: string;

  beforeAll(async () => {
    d = await createDemoWorld();
  });

  it('step 1: the ledger opens on the oracle sentence and urgency order', async () => {
    const v = ok(await getLedgerView(d.world.deps, ED, {}));
    expect(said(v)).toBe(
      '5 commitments carry $575,000 in ARR (1 without ARR recorded). 1 breached, 1 with no plan and 1 to watch.',
    );
    expect(v.rows.map((r) => [r.reference, r.risk?.label, r.slack?.figure, r.arr.text])).toEqual([
      ['C-105', 'Breached', '6 days past due', '$60,000'],
      ['C-103', 'Unplanned', 'No slack', '$95,000'],
      ['C-102', 'Watch', '+5 days', 'Not in source'],
      ['C-101', 'On track', '+16 days', '$240,000'],
      ['C-104', 'On track', '+59 days', '$180,000'],
    ]);
    const viewer = ok(await getLedgerView(d.world.deps, VIEWER, {}));
    expect(said(viewer)).toBe('5 commitments. 1 breached, 1 with no plan and 1 to watch.');
    expect(new Set(viewer.rows.map((r) => r.arr.text))).toEqual(new Set(['Restricted']));
    await assertInvariants(d);
  });

  it('step 2: PLAT-12 shows the two promises riding on it, least slack first', async () => {
    const ctx = ok(await getIssueContext(d.world.deps, ED, PLAT12));
    expect(ctx.commitments.map((c) => [c.reference, c.status, c.slackDays, c.arrText])).toEqual([
      ['C-101', 'ON_TRACK', 16, '$240,000'],
      ['C-104', 'ON_TRACK', 59, '$180,000'],
    ]);
    const viewer = ok(await getIssueContext(d.world.deps, VIEWER, PLAT12));
    for (const row of viewer.commitments) {
      expect(row).not.toHaveProperty('arr');
      expect(row).not.toHaveProperty('arrText');
    }
  });

  it('step 3: version 4.2 moves to Feb 12, 2027 and both promises re-forecast from one event', async () => {
    const message = await simulateVersionMove(d);
    expect(message).toBe(
      'Simulated Jira event: version 4.2 now releases Feb 12, 2027. Kept re-evaluated 2 commitments on PLAT-12.',
    );
    const ctx = ok(await getIssueContext(d.world.deps, ED, PLAT12));
    expect(ctx.commitments.map((c) => [c.reference, c.status, c.slackDays])).toEqual([
      ['C-101', 'AT_RISK', -12],
      ['C-104', 'ON_TRACK', 31],
    ]);
    const v = ok(await getLedgerView(d.world.deps, ED, {}));
    expect(said(v)).toBe(
      '5 commitments carry $575,000 in ARR (1 without ARR recorded). 1 breached, 1 at risk, 1 with no plan and 1 to watch.',
    );
    const slack = (ref: string): string | undefined =>
      v.rows.find((r) => r.reference === ref)?.slack?.figure;
    expect([slack('C-101'), slack('C-104')]).toEqual(['−12 days', '+31 days']);
    await assertInvariants(d);
  });

  it('step 4: C-101 detail tells the same story in words, and the risk queue records the change', async () => {
    const v = ok(await getCommitmentView(d.world.deps, ED, REF_ID('C-101')));
    expect(v.sentence).toBe(
      nb('The forecast, Feb 12, 2027, is 12 days after the promised Jan 31, 2027.'),
    );
    expect(v.status.risk?.label).toBe('At risk');
    expect(v.metrics.consequence).toBe('Termination right if more than 30 days late');
    const queue = ok(await getRiskQueue(d.world.deps, ED));
    expect(JSON.stringify(queue.forecastChanges)).toContain('Now At risk, −12 days');
    expect(JSON.stringify(queue.forecastChanges)).toContain('Now On track, +31 days');
  });

  it('step 5: a 14-day what-if on PLAT-20 puts C-102 at risk, and saves nothing', async () => {
    const before = {
      evaluations: d.world.evaluations.length,
      audit: d.world.audit.length,
      queued: d.world.queued.length,
      c102: JSON.stringify(d.world.commitments.get(REF_ID('C-102'))),
    };
    const sim = ok(await simulateSlip(d.world.deps, ED, PLAT20, { delayDays: 14 }));
    expect(sim.simulation).toBe('NOT_SAVED');
    const c102 = sim.commitments.find((c) => c.reference === 'C-102');
    expect(c102?.before).toMatchObject({
      status: 'WATCH',
      forecastDate: '2027-02-10',
      slackDays: 5,
    });
    expect(c102?.after).toMatchObject({
      status: 'AT_RISK',
      forecastDate: '2027-02-24',
      slackDays: -9,
    });
    expect(sim).not.toHaveProperty('exposure');
    expect({
      evaluations: d.world.evaluations.length,
      audit: d.world.audit.length,
      queued: d.world.queued.length,
      c102: JSON.stringify(d.world.commitments.get(REF_ID('C-102'))),
    }).toEqual(before);
    const ledger = ok(await getLedgerView(d.world.deps, ED, {}));
    expect(ledger.rows.find((r) => r.reference === 'C-102')?.risk?.label).toBe('Watch');
  });

  it("step 6: Jira refuses Won't Do on PLAT-20 while C-102 is active", async () => {
    const r = await simulateWontDo(d);
    expect(r.allowed).toBe(false);
    expect(r.references).toEqual(['C-102']);
    // Jira shows this text to anyone who can transition the issue: no customer, no ARR.
    expect(r.message).toBe(
      nb(
        "Kept: 1 active customer commitment depends on this work item (earliest contract date Feb 15, 2027). Waive or renegotiate in Kept before moving it to Won't Do or Cancelled. See the Customer commitments panel.",
      ),
    );
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe('ACTIVE');
  });

  it('step 7: PLAT-20 resolves and C-102 is delivered on Dec 16, 2026, waiting for the customer', async () => {
    await simulateResolvePlat20(d);
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe(
      'DELIVERED_PENDING_ACCEPTANCE',
    );
    const v = ok(await getLedgerView(d.world.deps, ED, {}));
    expect(v.rows.find((r) => r.reference === 'C-102')?.slack).toMatchObject({
      figure: '+61 days',
      words: 'Delivered 61 days before the date',
    });
    const key = await demoRequestKey(d);
    if (key === null) throw new Error('no acceptance request was raised');
    requestKey = key;
    await assertInvariants(d);
  });

  it('step 8: the customer sees only the allow-listed fields; anyone else sees nothing', async () => {
    const view = ok(await getPortalAcceptance(d.world.deps, CUSTOMER, requestKey));
    expect(view).toEqual({
      vendor: 'Northwind Analytics',
      promise: 'Bulk CSV import of shipment manifests',
      contractDate: nb('Feb 15, 2027'),
      deliveredOn: nb('Dec 16, 2026'),
      decision: 'Awaiting response',
      decidedAt: null,
      gapNote: null,
      canDecide: true,
    });
    const unknown = await getPortalAcceptance(d.world.deps, CUSTOMER, 'GLOBEX-99999');
    for (const who of [DEMO.acmeCsm, DEMO.viewer, 'acct-other-customer'])
      expect(await getPortalAcceptance(d.world.deps, { accountId: who }, requestKey)).toEqual(
        unknown,
      );
  });

  it('step 9: the customer accepts and C-102 is fulfilled on time', async () => {
    const accepted = ok(await confirmDelivery(d.world.deps, CUSTOMER, requestKey));
    expect(accepted).toMatchObject({ decision: 'Accepted', decidedAt: nb('Dec 16, 2026') });
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe('FULFILLED');
    const v = ok(await getLedgerView(d.world.deps, ED, {}));
    expect(v.stats.fulfilledOnTime).toEqual({ count: 1, refs: ['C-102'] });
    // The rest of the portfolio is where the demo left it.
    const byRef = new Map(v.rows.map((r) => [r.reference, r]));
    expect(byRef.get('C-103')?.risk?.label).toBe('Unplanned');
    expect(byRef.get('C-105')?.slack?.figure).toBe('6 days past due');
    expect(byRef.get('C-101')?.slack?.figure).toBe('−12 days');
    await assertInvariants(d);
  });
});
