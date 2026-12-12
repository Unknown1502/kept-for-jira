import { describe, expect, it } from 'vitest';

import {
  confirmDelivery,
  getPortalAcceptance,
  MIN_GAP_NOTE,
  reportGap,
  VENDOR_NAME_KEY,
} from '../../../src/application/presentation/portal-view';
import { DEMO, demoAtStep, demoRequestKey, REF_ID } from '../../helpers/demo-world';
import type { DemoWorld } from '../../helpers/demo-world';

const CUSTOMER = { accountId: DEMO.customer };

async function atDelivery(): Promise<{ d: DemoWorld; key: string }> {
  const d = await demoAtStep(7);
  const key = await demoRequestKey(d);
  if (key === null) throw new Error('no acceptance request was raised');
  return { d, key };
}

describe('portal acceptance view (JSM customer, demo step 8)', () => {
  it('returns exactly the allow-listed fields and nothing else', async () => {
    const { d, key } = await atDelivery();
    const r = await getPortalAcceptance(d.world.deps, CUSTOMER, key);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toEqual({
      vendor: 'Northwind Analytics',
      promise: 'Bulk CSV import of shipment manifests',
      contractDate: 'Feb 15, 2027',
      deliveredOn: 'Dec 16, 2026',
      decision: 'Awaiting response',
      decidedAt: null,
      gapNote: null,
      canDecide: true,
    });
  });

  it('carries no internal data: ARR, forecast, risk, owner, Jira keys, other promises, ids', async () => {
    const { d, key } = await atDelivery();
    const wire = JSON.stringify(await getPortalAcceptance(d.world.deps, CUSTOMER, key));
    for (const banned of [
      'arr',
      'slack',
      'forecast',
      'risk',
      'owner',
      'PLAT-',
      'C-10',
      'Acme',
      'Umbrella',
      DEMO.editor,
      DEMO.ownerNotInSource,
      REF_ID('C-102'),
      key,
      'consequence',
    ])
      expect(wire.toLowerCase()).not.toContain(banned.toLowerCase());
  });

  it('anyone but the request customer gets NOT_FOUND, the same as an unknown request', async () => {
    const { d, key } = await atDelivery();
    const unknown = await getPortalAcceptance(d.world.deps, CUSTOMER, 'GLOBEX-99999');
    expect(unknown.ok).toBe(false);
    for (const who of [DEMO.editor, DEMO.admin, DEMO.viewer, 'acct-someone-else']) {
      const r = await getPortalAcceptance(d.world.deps, { accountId: who }, key);
      expect(r).toEqual(unknown);
    }
    if (!unknown.ok) expect(unknown.error.code).toBe('NOT_FOUND');
  });

  it('falls back to a neutral vendor name when none is set', async () => {
    const { d, key } = await atDelivery();
    d.world.settings.delete(VENDOR_NAME_KEY);
    const r = await getPortalAcceptance(d.world.deps, CUSTOMER, key);
    expect(r.ok && r.value.vendor).toBe('Your vendor');
  });
});

describe('customer decisions', () => {
  it('confirming fulfils the promise once; a second decision is refused', async () => {
    const { d, key } = await atDelivery();
    const r = await confirmDelivery(d.world.deps, CUSTOMER, key);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({
      decision: 'Accepted',
      decidedAt: 'Dec 16, 2026',
      canDecide: false,
      gapNote: null,
    });
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe('FULFILLED');

    const again = await reportGap(d.world.deps, CUSTOMER, key, 'Changed my mind about this');
    expect(again.ok).toBe(false);
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe('FULFILLED');
  });

  it('another account cannot decide, and nothing changes', async () => {
    const { d, key } = await atDelivery();
    const r = await confirmDelivery(d.world.deps, { accountId: 'acct-someone-else' }, key);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe(
      'DELIVERED_PENDING_ACCEPTANCE',
    );
  });

  it(`a gap report needs ${String(MIN_GAP_NOTE)} characters after trimming`, async () => {
    const { d, key } = await atDelivery();
    const nine = 'x'.repeat(MIN_GAP_NOTE - 1);
    for (const note of [nine, `   ${nine}   `, '', null, 42, { text: 'x'.repeat(50) }]) {
      const r = await reportGap(d.world.deps, CUSTOMER, key, note);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: 'VALIDATION_FAILED', field: 'note' });
    }
    expect(d.world.commitments.get(REF_ID('C-102'))?.lifecycleState).toBe(
      'DELIVERED_PENDING_ACCEPTANCE',
    );

    const r = await reportGap(d.world.deps, CUSTOMER, key, '  Manifests over 10 MB fail.  ');
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({
      decision: 'Gap reported',
      gapNote: 'Manifests over 10 MB fail.',
      canDecide: false,
    });
    // The promise is Active again in a new delivery cycle.
    const c = d.world.commitments.get(REF_ID('C-102'));
    expect(c?.lifecycleState).toBe('ACTIVE');
    expect(c?.deliveryCycle).toBe(2);
  });
});
