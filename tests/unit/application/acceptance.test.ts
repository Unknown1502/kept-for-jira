import { describe, expect, it } from 'vitest';

import { decideAcceptance, getAcceptanceView } from '../../../src/application/acceptance-service';
import { recomputeCommitment } from '../../../src/application/recompute';
import { seedDemoScenario } from '../../helpers/seed';
import type { FakeWorld } from '../../helpers/fakes';
import { makeWorld } from '../../helpers/fakes';
import {
  activeLinkedCommitment,
  ADMIN,
  CUSTOMER,
  deliveredFacts,
  EDITOR,
  VIEWER,
} from '../../helpers/scenario';

const OTHER_CUSTOMER = { accountId: 'acct-customer-2' } as const;

async function delivered() {
  const s = await activeLinkedCommitment();
  s.world.behaviour.facts = () => deliveredFacts(s.world);
  const r = await recomputeCommitment(s.world.deps, {
    commitmentId: s.commitment.id,
    trigger: 't',
    correlationId: 'c',
  });
  if (!r.ok) throw new Error(r.error.code);
  const requestKey = [...s.world.acceptances.values()][0]?.jsmRequestKey ?? '';
  return { ...s, requestKey };
}

const state = (w: FakeWorld, id: string) => w.commitments.get(id)?.lifecycleState;

describe('customer acceptance: the only road to FULFILLED', () => {
  it('the reporter confirms: FULFILLED, decision, actor, request key and note recorded in the audit', async () => {
    const { world, commitment, requestKey } = await delivered();
    expect(state(world, commitment.id)).toBe('DELIVERED_PENDING_ACCEPTANCE');
    const r = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', 'Looks good');
    expect(r.ok && r.value.state).toBe('CONFIRMED');
    expect(state(world, commitment.id)).toBe('FULFILLED');
    const event = world.audit.find((a) => a.type === 'CUSTOMER_CONFIRMED');
    expect(event?.actor).toBe(CUSTOMER.accountId);
    expect(event?.afterJson).toContain(requestKey);
    expect(event?.afterJson).toContain('Looks good');
    const stored = [...world.acceptances.values()][0];
    expect(stored).toMatchObject({ state: 'CONFIRMED', decidedBy: CUSTOMER.accountId });
  });

  it('a different customer cannot read or decide; the answer is indistinguishable from "unknown key"', async () => {
    const { world, commitment, requestKey } = await delivered();
    for (const attempt of [
      () => getAcceptanceView(world.deps, OTHER_CUSTOMER, requestKey),
      () => decideAcceptance(world.deps, OTHER_CUSTOMER, requestKey, 'CONFIRM', null),
      () => decideAcceptance(world.deps, VIEWER, requestKey, 'CONFIRM', null),
      () => decideAcceptance(world.deps, EDITOR, requestKey, 'CONFIRM', null),
    ]) {
      const r = await attempt();
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
    }
    const unknown = await decideAcceptance(world.deps, OTHER_CUSTOMER, 'ACC-999', 'CONFIRM', null);
    expect(!unknown.ok && unknown.error.code).toBe('NOT_FOUND');
    expect(state(world, commitment.id)).toBe('DELIVERED_PENDING_ACCEPTANCE');
    expect(world.logs.some((l) => l.event === 'acceptance.access_denied')).toBe(true);
  });

  it('a spoofed request key or malformed identifiers are rejected', async () => {
    const { world } = await delivered();
    for (const key of ['', 'acc-1', "ACC-1' OR 1=1", 42, null, undefined, { $ne: null }]) {
      const r = await decideAcceptance(world.deps, CUSTOMER, key, 'CONFIRM', null);
      expect(r.ok).toBe(false);
    }
  });

  it('replays and duplicate clicks produce exactly one decision and one audit event', async () => {
    const { world, requestKey } = await delivered();
    const results = await Promise.all([
      decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null),
      decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null),
      decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null),
    ]);
    expect(world.audit.filter((a) => a.type === 'CUSTOMER_CONFIRMED')).toHaveLength(1);
    expect(results.some((r) => r.ok)).toBe(true);
    const replay = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null);
    expect(world.audit.filter((a) => a.type === 'CUSTOMER_CONFIRMED')).toHaveLength(1);
    expect(replay.ok || replay.error.code === 'CONFLICT').toBe(true);
  });

  it('a simultaneous confirm and gap report cannot leave acceptance and commitment disagreeing', async () => {
    const { world, commitment, requestKey } = await delivered();
    await Promise.all([
      decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null),
      decideAcceptance(world.deps, CUSTOMER, requestKey, 'REPORT_GAP', 'missing'),
    ]);
    const acceptance = [...world.acceptances.values()][0];
    const lifecycle = state(world, commitment.id);
    expect(
      (acceptance?.state === 'CONFIRMED' && lifecycle === 'FULFILLED') ||
        (acceptance?.state === 'GAP_REPORTED' && lifecycle === 'ACTIVE'),
    ).toBe(true);
    expect(
      world.audit.filter((a) => a.type === 'CUSTOMER_CONFIRMED' || a.type === 'GAP_REPORTED'),
    ).toHaveLength(1);
  });

  it('a confirmed request cannot be flipped to a gap report', async () => {
    const { world, commitment, requestKey } = await delivered();
    await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null);
    const flip = await decideAcceptance(
      world.deps,
      CUSTOMER,
      requestKey,
      'REPORT_GAP',
      'actually no',
    );
    expect(flip.ok).toBe(false);
    expect(state(world, commitment.id)).toBe('FULFILLED');
  });

  it('reporting a gap needs an explanation, returns to ACTIVE, starts a new cycle, and re-evaluates', async () => {
    const { world, commitment, requestKey } = await delivered();
    const noNote = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'REPORT_GAP', '  ');
    expect(noNote.ok).toBe(false);
    expect(state(world, commitment.id)).toBe('DELIVERED_PENDING_ACCEPTANCE');

    world.queued.length = 0;
    const r = await decideAcceptance(
      world.deps,
      CUSTOMER,
      requestKey,
      'REPORT_GAP',
      'Export is missing columns',
    );
    expect(r.ok && r.value.state).toBe('GAP_REPORTED');
    const stored = world.commitments.get(commitment.id);
    expect(stored).toMatchObject({
      lifecycleState: 'ACTIVE',
      deliveryCycle: 2,
      riskStatus: 'UNKNOWN',
    });
    expect(world.audit.find((a) => a.type === 'GAP_REPORTED')?.afterJson).toContain(
      'Export is missing columns',
    );
    expect(world.queued.map((q) => q.reason)).toContain('gap_reported');
  });

  it('after a gap the SAME Jira Done asks nothing new (ADR 0022); the old request can no longer be decided', async () => {
    const { world, commitment, requestKey } = await delivered();
    await decideAcceptance(world.deps, CUSTOMER, requestKey, 'REPORT_GAP', 'missing');
    world.clock.set('2026-12-12', '12:30:00');
    await recomputeCommitment(world.deps, {
      commitmentId: commitment.id,
      trigger: 't',
      correlationId: 'c',
    });
    // One request in total. Cycle 2 holds a row that waits for the work to be delivered again; the
    // full redelivery flow is in gap-hold.test.ts.
    expect(world.gatewayCalls).toHaveLength(1);
    expect(
      [...world.acceptances.values()]
        .sort((x, y) => x.deliveryCycle - y.deliveryCycle)
        .map((a) => [a.deliveryCycle, a.state]),
    ).toEqual([
      [1, 'GAP_REPORTED'],
      [2, 'AWAITING_REDELIVERY'],
    ]);
    expect(state(world, commitment.id)).toBe('ACTIVE');
    const stale = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null);
    expect(stale.ok).toBe(false);
  });

  it('an interrupted decision (acceptance saved, lifecycle not) is completed by the replay', async () => {
    const { world, commitment, requestKey } = await delivered();
    const acceptance = [...world.acceptances.values()][0]!;
    world.acceptances.set(acceptance.id, {
      ...acceptance,
      state: 'CONFIRMED',
      decidedBy: CUSTOMER.accountId,
    });
    expect(state(world, commitment.id)).toBe('DELIVERED_PENDING_ACCEPTANCE');
    const r = await decideAcceptance(world.deps, CUSTOMER, requestKey, 'CONFIRM', null);
    expect(r.ok).toBe(true);
    expect(state(world, commitment.id)).toBe('FULFILLED');
  });

  it('the customer view exposes no commercial data', async () => {
    const { world, requestKey } = await delivered();
    const view = await getAcceptanceView(world.deps, CUSTOMER, requestKey);
    expect(view.ok && view.value).toMatchObject({
      title: 'Scheduled PDF reports',
      decidable: true,
      state: 'REQUESTED',
    });
    const text = JSON.stringify(view);
    for (const secret of ['24000000', 'Termination', 'MSA', 'acct-owner-1', 'arr']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('Seeder v1', () => {
  it('creates five synthetic, active commitments and is repeatable without duplicates', async () => {
    const world = makeWorld();
    const first = await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    expect(first.ok && first.value.created).toEqual(['C-101', 'C-104', 'C-102', 'C-103', 'C-105']);
    const second = await seedDemoScenario(world.deps, ADMIN, 'acct-owner-1');
    expect(second.ok && second.value.created).toEqual([]);
    expect(second.ok && second.value.alreadyPresent).toHaveLength(5);
    expect(world.commitments.size).toBe(5);
    for (const c of world.commitments.values()) {
      expect(c.isSynthetic).toBe(true);
      expect(c.lifecycleState).toBe('ACTIVE');
      // v2: exact source names; demo data is marked by the synthetic flag and its C-1xx reference
      expect(c.customerName).not.toContain('(demo)');
      expect(c.reference).toMatch(/^C-10[1-5]$/);
    }
  });

  it('is Jira-administrator-only: editors and viewers are refused and nothing is written', async () => {
    const world = makeWorld();
    for (const caller of [VIEWER, EDITOR]) {
      const r = await seedDemoScenario(world.deps, caller, 'acct-owner-1');
      expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    }
    expect(world.commitments.size).toBe(0);
    expect(world.audit).toHaveLength(0);
  });
});
