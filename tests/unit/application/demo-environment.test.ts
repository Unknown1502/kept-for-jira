/**
 * P0-3 demo environment (ADR 0011): admin-only load, honest readiness, idempotency, and a reset
 * that removes ONLY what the seeder created. covers: R1, R2, R3, R4, R5
 */
import { describe, expect, it } from 'vitest';

import {
  DEMO_GENERATION_KEY,
  DEMO_LOCK_KEY,
  getDemoStatus,
  loadDemoData,
  resetDemoData,
} from '../../../src/application/demo-environment';
import { DEMO_CLOCK_KEY } from '../../../src/application/demo-clock';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../../src/application/ledger-service';
import { VENDOR_NAME_KEY } from '../../../src/application/presentation/portal-view';
import { demoCommitmentId, seedDemoScenario } from '../../../src/application/seed';
import { updateSettings } from '../../../src/application/settings-service';
import { makeClock, makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { ADMIN, EDITOR, VIEWER } from '../../helpers/scenario';

/** Dates are rendered with non-breaking spaces so they never wrap. */
const nb = (s: string): string => s.replace(/^(\w{3}) /, '$1\u00a0');

const REFS = ['C-101', 'C-104', 'C-102', 'C-103', 'C-105'];
const ISSUES = [
  ['PLAT-12', '10001'],
  ['PLAT-20', '10020'],
  ['PLAT-31', '10031'],
] as const;

function demoReadyWorld(realDay?: string): FakeWorld {
  const world = makeWorld(realDay === undefined ? {} : { clock: makeClock(realDay, '09:00:00') });
  for (const [key, id] of ISSUES)
    world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
  return world;
}

const synthetic = (w: FakeWorld) => [...w.commitments.values()].filter((c) => c.isSynthetic);
const activeLinks = (w: FakeWorld) => [...w.links.values()].filter((l) => l.removedAt === null);

async function load(w: FakeWorld) {
  const r = await loadDemoData(w.deps, ADMIN);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

async function realCommitment(w: FakeWorld, name = 'Acme Health', link: string | null = 'PLAT-12') {
  const created = await createCommitment(w.deps, EDITOR, {
    customerName: name,
    title: 'Scheduled PDF reports',
    dueDate: '2027-01-31',
    arr: 12_300_000,
    ownerAccountId: 'acct-owner-1',
    sourceRef: 'MSA 9.1',
  });
  if (!created.ok) throw new Error(created.error.message);
  const active = await activateCommitment(
    w.deps,
    EDITOR,
    created.value.id,
    created.value.rowVersion,
  );
  if (!active.ok) throw new Error(active.error.message);
  if (link !== null) {
    const l = await linkIssue(w.deps, EDITOR, created.value.id, link, 'PRIMARY');
    if (!l.ok) throw new Error(l.error.message);
  }
  return created.value.id;
}

describe('Load demo data (R1)', () => {
  it('a fresh load creates exactly the five synthetic commitments, links, owners, vendor and clock', async () => {
    const w = demoReadyWorld();
    const r = await load(w);

    expect(r.outcome).toBe('LOADED');
    expect(r.created).toEqual(REFS);
    expect(r.failed).toEqual([]);
    expect(r.messages).toEqual(['Demo data loaded', 'Jira artifacts configured']);
    expect(w.commitments.size).toBe(5);
    for (const c of w.commitments.values()) {
      expect(c.isSynthetic).toBe(true);
      expect(c.id).toBe(demoCommitmentId(c.reference ?? '', 0));
      // No owner from the client: the administrator who loaded it owns every row.
      expect(c.ownerAccountId).toBe(ADMIN.accountId);
    }
    const linked = activeLinks(w)
      .map((l) => `${w.commitments.get(l.commitmentId)?.reference ?? '?'}>${l.issueKey}`)
      .sort();
    expect(linked).toEqual(['C-101>PLAT-12', 'C-102>PLAT-20', 'C-104>PLAT-12', 'C-105>PLAT-31']);
    expect(w.settings.get(DEMO_CLOCK_KEY)).toBe('2026-12-16');
    expect(w.settings.get(VENDOR_NAME_KEY)).toBe('Northwind Analytics');
    // Derived properties written for every demo epic; PLAT-12 carries two promises.
    expect(w.properties.get('10001')?.activeCount).toBe(2);
    expect(w.properties.get('10020')?.activeCount).toBe(1);
    expect(w.properties.get('10031')?.activeCount).toBe(1);
    // Every row was evaluated by the engine.
    for (const ref of REFS) {
      expect(w.evaluations.some((e) => e.commitmentId === demoCommitmentId(ref))).toBe(true);
    }
  });

  it('server-side owners apply per reference; the default owner covers the rest', async () => {
    const w = demoReadyWorld();
    const r = await loadDemoData(w.deps, ADMIN, {
      ownerAccountId: 'acct-owner-default',
      owners: { 'C-101': 'acct-acme-csm' },
    });
    expect(r.ok).toBe(true);
    const owner = (ref: string) => w.commitments.get(demoCommitmentId(ref))?.ownerAccountId;
    expect(owner('C-101')).toBe('acct-acme-csm');
    expect(owner('C-104')).toBe('acct-owner-default');
  });

  it('loading three times leaves exactly five rows and adds no link, property write or audit event', async () => {
    const w = demoReadyWorld();
    await load(w);
    const audit = w.audit.length;
    const evaluations = w.evaluations.length;
    const settings = new Map(w.settings);
    settings.delete('_demo_last_operation');

    const second = await load(w);
    const third = await load(w);

    expect(second.outcome).toBe('ALREADY_LOADED');
    expect(third.outcome).toBe('ALREADY_LOADED');
    expect(third.created).toEqual([]);
    expect(third.alreadyPresent).toEqual(REFS);
    expect(third.messages[0]).toBe('Demo data already loaded');
    expect(w.commitments.size).toBe(5);
    expect(activeLinks(w)).toHaveLength(4);
    expect(w.audit.length).toBe(audit);
    expect(w.evaluations.length).toBe(evaluations);
    for (const [key, value] of settings) expect(w.settings.get(key)).toBe(value);
  });

  it('recovers a partial seed: rows without links are linked and evaluated, nothing duplicated', async () => {
    const w = demoReadyWorld();
    // An interrupted earlier load: rows exist, no links, no evaluations.
    await seedDemoScenario(w.deps, ADMIN, ADMIN.accountId);
    expect(activeLinks(w)).toHaveLength(0);

    const r = await load(w);

    expect(r.outcome).toBe('LOADED');
    expect(r.created).toEqual([]);
    expect([...r.updated].sort()).toEqual(['C-101', 'C-102', 'C-104', 'C-105']);
    expect(w.commitments.size).toBe(5);
    expect(activeLinks(w)).toHaveLength(4);
    expect(w.audit.filter((a) => a.type === 'COMMITMENT_CREATED')).toHaveLength(5);
  });

  it('a load that failed half way reports it, and the next load finishes the job', async () => {
    const w = demoReadyWorld();
    w.behaviour.linkWriteFails = true;
    const first = await load(w);
    expect(first.outcome).toBe('INCOMPLETE');
    expect(first.failed.map((f) => `${f.reference ?? '-'}:${f.step}`)).toEqual([
      'C-101:link',
      'C-104:link',
      'C-102:link',
      'C-105:link',
    ]);
    expect(first.messages).toContain('Demo setup incomplete');

    w.behaviour.linkWriteFails = false;
    const second = await load(w);
    expect(second.outcome).toBe('LOADED');
    expect(second.updated).toHaveLength(4);
    expect(w.commitments.size).toBe(5);
    expect(activeLinks(w)).toHaveLength(4);
  });

  it('keeps a vendor name and demo date the administrator already chose', async () => {
    const w = demoReadyWorld();
    await updateSettings(w.deps, ADMIN, { vendorName: 'Contoso', demoClockDate: '2027-01-20' });
    await load(w);
    expect(w.settings.get(VENDOR_NAME_KEY)).toBe('Contoso');
    expect(w.settings.get(DEMO_CLOCK_KEY)).toBe('2027-01-20');
  });
});

describe('Load refuses to mix with genuine data (R2)', () => {
  it('when a real commitment holds C-101, nothing is created and the real record is untouched', async () => {
    const w = demoReadyWorld();
    const realId = await realCommitment(w);
    const before = structuredClone(w.commitments.get(realId));
    const audit = w.audit.length;

    const r = await loadDemoData(w.deps, ADMIN);

    expect(!r.ok && r.error.code).toBe('CONFLICT');
    expect(!r.ok && r.error.message).toContain('C-101');
    expect(synthetic(w)).toHaveLength(0);
    expect(w.commitments.get(realId)).toEqual(before);
    expect(w.audit.length).toBe(audit);
    expect(w.settings.has(DEMO_CLOCK_KEY)).toBe(false);
    expect(w.settings.get(DEMO_LOCK_KEY)).toBe('');
    const status = await getDemoStatus(w.deps, ADMIN);
    expect(status.ok && status.value.state).toBe('BLOCKED');
  });
});

describe('Readiness is reported, never assumed (R3)', () => {
  it('missing or forbidden demo epics make the load INCOMPLETE and leave those rows unlinked', async () => {
    const w = demoReadyWorld();
    w.behaviour.resolvable.delete('PLAT-20');
    w.behaviour.resolvable.set('PLAT-31', 'PERMISSION_DENIED');

    const r = await load(w);

    expect(r.outcome).toBe('INCOMPLETE');
    expect(r.readiness.jira).toBe('MISSING');
    expect(r.readiness.missingIssues).toEqual(['PLAT-20', 'PLAT-31']);
    expect(r.messages).toEqual([
      'Demo data loaded',
      'Jira artifacts missing: PLAT-20, PLAT-31',
      'Demo setup incomplete',
    ]);
    expect(activeLinks(w).map((l) => l.issueKey)).toEqual(['PLAT-12', 'PLAT-12']);
    expect(w.commitments.size).toBe(5);
  });

  it('a failed property write is reported as pending, not as ready', async () => {
    const w = demoReadyWorld();
    w.behaviour.propertyWriteFails = true;
    const r = await load(w);
    expect(r.outcome).toBe('INCOMPLETE');
    expect(r.readiness.propertySyncPending).toEqual(['PLAT-12', 'PLAT-20', 'PLAT-31']);
    expect(r.messages).toContain('Property synchronization pending: PLAT-12, PLAT-20, PLAT-31');
  });

  it('status reports state, readiness, clock and the last result', async () => {
    const w = demoReadyWorld();
    const empty = await getDemoStatus(w.deps, ADMIN);
    expect(empty.ok && empty.value.state).toBe('NOT_LOADED');
    expect(empty.ok && empty.value.demoClock.active).toBe(false);
    expect(empty.ok && empty.value.lastOperation).toBeNull();

    await load(w);
    const s = await getDemoStatus(w.deps, ADMIN);
    if (!s.ok) throw new Error(s.error.message);
    expect(s.value.state).toBe('LOADED');
    expect(s.value.present).toEqual(REFS);
    expect(s.value.demoClock).toEqual({
      active: true,
      date: '2026-12-16',
      dateLabel: nb('Dec 16, 2026'),
      label: 'DEMO CLOCK — SYNTHETIC DATA ONLY',
    });
    expect(s.value.readiness.jira).toBe('CONFIGURED');
    expect(s.value.lastOperation?.kind).toBe('LOAD');
    expect(s.value.lastOperation?.outcome).toBe('LOADED');
    expect(s.value.lastOperation?.atLabel).toBe(nb('Dec 12, 2026'));
  });

  it('a corrupt generation counter fails loudly and releases the lock', async () => {
    const w = demoReadyWorld();
    w.settings.set(DEMO_GENERATION_KEY, 'banana');
    await expect(loadDemoData(w.deps, ADMIN)).rejects.toThrow('unreadable');
    expect(w.commitments.size).toBe(0);
    expect(w.settings.get(DEMO_LOCK_KEY)).toBe('');
  });
});

describe('Reset demo data (R4)', () => {
  it('requires explicit confirmation', async () => {
    const w = demoReadyWorld();
    await load(w);
    for (const input of [undefined, {}, { confirm: 'true' }, { confirm: 1 }]) {
      const r = await resetDemoData(w.deps, ADMIN, input);
      expect(!r.ok && r.error.code).toBe('VALIDATION_FAILED');
    }
    expect(w.commitments.size).toBe(5);
  });

  it('removes only the seeded rows; a genuine look-alike on a shared issue survives with its link', async () => {
    const w = demoReadyWorld();
    await load(w);
    // Same customer and title as C-101, on the same epic: only the markers decide.
    const realId = await realCommitment(w, 'Acme Health', 'PLAT-12');
    const realBefore = w.commitments.get(realId);

    const r = await resetDemoData(w.deps, ADMIN, { confirm: true });

    expect(r.ok && r.value.outcome).toBe('RESET');
    expect(r.ok && r.value.removed).toEqual(REFS);
    expect([...w.commitments.keys()]).toEqual([realId]);
    expect(w.commitments.get(realId)).toEqual(realBefore);
    expect(activeLinks(w).map((l) => `${l.commitmentId}>${l.issueKey}`)).toEqual([
      `${realId}>PLAT-12`,
    ]);
    // Shared issue: recomputed from the genuine commitment that remains. Demo-only issues: cleared.
    expect(w.properties.get('10001')?.activeCount).toBe(1);
    expect(w.properties.get('10020')).toBeNull();
    expect(w.properties.get('10031')).toBeNull();
    // Jira itself is never asked to delete anything: the directory is unchanged.
    expect([...w.behaviour.resolvable.keys()].sort()).toEqual(['PLAT-12', 'PLAT-20', 'PLAT-31']);
  });

  it('audits each removal with the real time and actor, and keeps all earlier history', async () => {
    const w = demoReadyWorld();
    await load(w);
    const history = [...w.audit];
    await resetDemoData(w.deps, ADMIN, { confirm: true });
    const removed = w.audit.filter((a) => a.type === 'DEMO_RECORD_REMOVED');
    expect(removed).toHaveLength(5);
    for (const e of removed) {
      expect(e.actor).toBe(ADMIN.accountId);
      expect(e.at).toBe(w.clock.now());
    }
    for (const e of history) expect(w.audit).toContainEqual(e);
  });

  it('restores only demo settings: clock off, seeder vendor cleared, everything else kept', async () => {
    const w = demoReadyWorld();
    await updateSettings(w.deps, ADMIN, {
      editorGroup: 'kept-editors',
      timeZone: 'Europe/Berlin',
      riskMarginDays: 9,
    });
    await load(w);
    await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(w.settings.get(DEMO_CLOCK_KEY)).toBe('');
    expect(w.settings.get(VENDOR_NAME_KEY)).toBe('');
    expect(w.settings.get('editor_group')).toBe('kept-editors');
    expect(w.settings.get('time_zone')).toBe('Europe/Berlin');
    expect(w.settings.get('risk_margin_days')).toBe('9');
  });

  it('never clears a vendor name the administrator chose', async () => {
    const w = demoReadyWorld();
    await updateSettings(w.deps, ADMIN, { vendorName: 'Contoso' });
    await load(w);
    await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(w.settings.get(VENDOR_NAME_KEY)).toBe('Contoso');
  });

  it('a partial failure is reported, keeps the generation, and a retry completes it', async () => {
    const w = demoReadyWorld();
    await load(w);
    w.behaviour.deleteFails = true;
    const first = await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(first.ok && first.value.outcome).toBe('PARTIAL');
    expect(first.ok && first.value.failed.map((f) => f.reference)).toEqual(REFS);
    expect(synthetic(w)).toHaveLength(5);
    expect(w.settings.get(DEMO_GENERATION_KEY)).toBeUndefined();
    expect(w.settings.get(DEMO_CLOCK_KEY)).toBe('2026-12-16');

    w.behaviour.deleteFails = false;
    const second = await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(second.ok && second.value.outcome).toBe('RESET');
    expect(w.commitments.size).toBe(0);
    // Write-ahead audit ids are deterministic: the retry did not duplicate them.
    expect(w.audit.filter((a) => a.type === 'DEMO_RECORD_REMOVED')).toHaveLength(5);
  });

  it('a row with an unfinished change is not deleted until that change is settled', async () => {
    const w = demoReadyWorld();
    await load(w);
    w.behaviour.auditAppendFails = true;
    const r = await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(r.ok && r.value.outcome).toBe('PARTIAL');
    expect(synthetic(w)).toHaveLength(5);
  });

  it('repeated reset is harmless', async () => {
    const w = demoReadyWorld();
    await load(w);
    await resetDemoData(w.deps, ADMIN, { confirm: true });
    const again = await resetDemoData(w.deps, ADMIN, { confirm: true });
    expect(again.ok && again.value.outcome).toBe('NOTHING_TO_RESET');
    expect(again.ok && again.value.messages).toEqual(['No demo data to remove']);
    expect(w.audit.filter((a) => a.type === 'DEMO_RECORD_REMOVED')).toHaveLength(5);
  });

  it('reset then reload recreates the same five references under fresh ids with no old history', async () => {
    const w = demoReadyWorld();
    await load(w);
    const oldIds = [...w.commitments.keys()];
    await resetDemoData(w.deps, ADMIN, { confirm: true });

    const again = await load(w);

    expect(again.outcome).toBe('LOADED');
    expect(again.created).toEqual(REFS);
    expect(w.commitments.size).toBe(5);
    const fresh = [...w.commitments.values()];
    expect(fresh.map((c) => c.reference).sort()).toEqual([...REFS].sort());
    for (const c of fresh) {
      expect(oldIds).not.toContain(c.id);
      expect(c.id).toBe(demoCommitmentId(c.reference ?? '', 1));
      const ownHistory = w.audit.filter((a) => a.commitmentId === c.id).map((a) => a.type);
      expect(ownHistory).not.toContain('DEMO_RECORD_REMOVED');
    }
    expect(activeLinks(w)).toHaveLength(4);
    expect(w.settings.get(DEMO_CLOCK_KEY)).toBe('2026-12-16');
  });
});

describe('Load and reset never interleave (R5)', () => {
  it('concurrent load and reset: one runs, the other is told to retry, and the lock is released', async () => {
    const w = demoReadyWorld();
    await load(w);
    const [a, b] = await Promise.all([
      loadDemoData(w.deps, ADMIN),
      resetDemoData(w.deps, ADMIN, { confirm: true }),
    ]);
    const outcomes = [a, b].map((r) => (r.ok ? 'OK' : r.error.code)).sort();
    expect(outcomes).toEqual(['CONFLICT', 'OK']);
    expect(w.settings.get(DEMO_LOCK_KEY)).toBe('');
    // Consistent end state either way: all five or none.
    expect([0, 5]).toContain(synthetic(w).length);
    expect((await loadDemoData(w.deps, ADMIN)).ok).toBe(true);
    expect(synthetic(w)).toHaveLength(5);
  });

  it('a lock left by a crashed run expires; a live one is respected', async () => {
    const w = demoReadyWorld();
    w.settings.set(DEMO_LOCK_KEY, 'op-1|2026-12-12T12:04:00.000Z');
    const busy = await loadDemoData(w.deps, ADMIN);
    expect(!busy.ok && busy.error.code).toBe('CONFLICT');
    expect(w.commitments.size).toBe(0);

    w.settings.set(DEMO_LOCK_KEY, 'op-1|2026-12-12T11:59:59.000Z');
    expect((await loadDemoData(w.deps, ADMIN)).ok).toBe(true);
  });
});

describe('Only Jira administrators (R1, R4)', () => {
  it.each([
    ['editor', EDITOR],
    ['viewer', VIEWER],
  ])('a %s can neither read status, load nor reset, and nothing is written', async (_n, who) => {
    const w = demoReadyWorld();
    await load(w);
    const audit = w.audit.length;
    const settings = new Map(w.settings);
    for (const r of [
      await getDemoStatus(w.deps, who),
      await loadDemoData(w.deps, who),
      await resetDemoData(w.deps, who, { confirm: true }),
    ]) {
      expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    }
    expect(synthetic(w)).toHaveLength(5);
    expect(w.audit.length).toBe(audit);
    expect(new Map(w.settings)).toEqual(settings);
  });

  it.each([
    ['editor', EDITOR],
    ['viewer', VIEWER],
  ])('on a fresh site a refused %s load writes no setting, lock or row', async (_n, who) => {
    const w = demoReadyWorld();
    const r = await loadDemoData(w.deps, who);
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    expect([...w.settings.keys()]).toEqual([]);
    expect(w.commitments.size).toBe(0);
    expect(w.audit).toHaveLength(0);
  });

  it('fails closed when Jira cannot confirm the administrator', async () => {
    const w = demoReadyWorld();
    w.deps.authorizer.isJiraAdmin = () => Promise.reject(new Error('jira 503'));
    const r = await loadDemoData(w.deps, ADMIN);
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
    expect(w.commitments.size).toBe(0);
  });
});
