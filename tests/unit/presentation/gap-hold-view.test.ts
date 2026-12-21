import { describe, expect, it } from 'vitest';

import { getProofPack } from '../../../src/application/proof-pack';
import { getProtectionCenter } from '../../../src/application/protection-center';
import { getCommitmentView } from '../../../src/application/presentation/commitment-view';
import { getLedgerView } from '../../../src/application/presentation/ledger-view';
import { markReadyForReacceptance } from '../../../src/application/gap-hold';
import { at, gapped, GAP_NOTE, redeliver, rows, run } from '../../helpers/gap-scenario';
import type { FakeWorld } from '../../helpers/fakes';
import { EDITOR, VIEWER } from '../../helpers/scenario';

/** What the people inside Jira see while a customer's gap report holds a commitment (ADR 0022). */
async function view(world: FakeWorld, id: string, who: { readonly accountId: string } = EDITOR) {
  const r = await getCommitmentView(world.deps, who, id);
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

describe('the detail page while the gap is unresolved', () => {
  it('tells an editor what happened, what Kept waits for, and offers the explicit action', async () => {
    const { world, id } = await gapped();
    at(world, '11:05:00');
    await run(world, id);
    const v = await view(world, id);

    expect(v.lifecycleState).toBe('ACTIVE');
    expect(v.status.acceptance).toBe('Gap reported');
    expect(v.sentence).toMatch(/reported a gap/i);
    expect(v.sentence).toMatch(/delivered again/i);
    expect(v.nextStep.text).toMatch(/reported a gap/i);
    expect(v.nextStep.text).toMatch(/delivered again/i);
    expect(v.nextStep.action).toMatchObject({
      kind: 'mark-ready',
      label: 'Mark ready for re-acceptance',
    });
    expect(v.acceptanceText).toContain('Dec\u00a012, 2026');
    expect(v.acceptanceText).toContain(GAP_NOTE);
    expect(v.timeline.map((e) => e.title)).toContain('Customer reported a gap');
  });

  it('shows a viewer the same facts but no action and not the customer note', async () => {
    const { world, id } = await gapped();
    const v = await view(world, id, VIEWER);
    expect(v.status.acceptance).toBe('Gap reported');
    expect(v.nextStep.action.kind).toBe('none');
    expect(JSON.stringify(v)).not.toContain(GAP_NOTE);
  });

  it('after redelivery it asks again and says so in the timeline', async () => {
    const { world, id } = await gapped();
    await redeliver(world, id);
    const v = await view(world, id);
    expect(v.status.acceptance).toBe('Awaiting response');
    expect(v.nextStep.action.kind).not.toBe('mark-ready');
    const titles = v.timeline.map((e) => e.title);
    expect(titles).toContain('Ready for acceptance again');
    expect(titles.indexOf('Customer reported a gap')).toBeLessThan(
      titles.indexOf('Ready for acceptance again'),
    );
  });

  it('records an editor release in the timeline with the editor and the reason', async () => {
    const { world, id } = await gapped();
    await markReadyForReacceptance(
      world.deps,
      EDITOR,
      id,
      'Fixed the export columns and checked them with the customer.',
    );
    const entry = (await view(world, id)).timeline.find(
      (e) => e.title === 'Ready for acceptance again',
    );
    expect(entry?.actor).toBe(EDITOR.accountId);
    expect(entry?.explanation).toContain('Fixed the export columns');
  });
});

describe('other surfaces that read the acceptance state', () => {
  it('the ledger shows the held commitment as "Gap reported", not "Not requested"', async () => {
    const { world, id } = await gapped();
    const ledger = await getLedgerView(world.deps, EDITOR, undefined);
    if (!ledger.ok) throw new Error(ledger.error.code);
    const row = ledger.value.rows.find((r) => r.id === id);
    expect(row?.acceptance).toBe('Gap reported');
  });

  it('the Proof Pack says a gap was reported and the promise is not fulfilled', async () => {
    const { world, id } = await gapped();
    const pack = await getProofPack(world.deps, VIEWER, id);
    if (!pack.ok) throw new Error(pack.error.code);
    expect(pack.value.acceptance).toMatchObject({
      label: 'Gap reported',
      decidedOn: '2026-12-12',
    });
    expect(pack.value.acceptance.note).toMatch(/not fulfilled/i);
  });

  it('Promise Protection raises a HIGH action for the held promise', async () => {
    const { world, id } = await gapped();
    at(world, '11:05:00');
    await run(world, id);
    const center = await getProtectionCenter(world.deps, EDITOR);
    if (!center.ok) throw new Error(center.error.code);
    const action = center.value.actions.find(
      (a) => a.category === 'PENDING_ACCEPTANCE' && a.promises.some((p) => p.id === id),
    );
    expect(action).toMatchObject({ severity: 'HIGH', title: 'The customer reported a gap' });
    expect(action?.explanation).toMatch(/delivered again/i);
  });

  it('the hold row is not shown as a request anywhere: the held cycle has no request key', async () => {
    const { world } = await gapped();
    expect(rows(world)[1]).toMatchObject({ state: 'AWAITING_REDELIVERY', jsmRequestKey: null });
  });
});
