/**
 * P0-3 security: the demo environment through the resolver's entry point (`handleApiRequest`)
 * with the REAL Jira-group authorizer over a fake Jira identity API. covers: R7
 * Live Jira permission behaviour is BLOCKED (no site); this proves the server-side rules.
 */
import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../src/application/api';
import type { ApiResponse } from '../../src/application/api';
import type { Deps } from '../../src/application/ports';
import { demoCommitmentId } from '../../src/application/seed';
import { createJiraAuthorizer } from '../../src/infrastructure/jira/jira-authorizer';
import { makeWorld } from '../helpers/fakes';
import type { FakeWorld } from '../helpers/fakes';

const EDITOR_ID = 'acct-editor-1';
const VIEWER_ID = 'acct-viewer-1';
const ADMIN_ID = 'acct-admin-1';
const DEMO_ARR = ['24000000', '18000000', '9500000', '6000000'];

function setup(admins: string[] = [ADMIN_ID]): { world: FakeWorld; deps: (as: string) => Deps } {
  const world = makeWorld();
  world.settings.set('editor_group', 'kept-editors');
  for (const [key, id] of [
    ['PLAT-12', '10001'],
    ['PLAT-20', '10020'],
    ['PLAT-31', '10031'],
  ] as const) {
    world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
  }
  const groups: Record<string, string[]> = { [EDITOR_ID]: ['kept-editors'] };
  const deps = (as: string): Deps => ({
    ...world.deps,
    authorizer: createJiraAuthorizer({
      invokerAccountId: as,
      settings: world.deps.settings,
      jira: {
        userGroups: (id) =>
          Promise.resolve((groups[id] ?? []).map((name) => ({ name, groupId: `id-${name}` }))),
        adminPermission: () =>
          Promise.resolve({ permissions: { ADMINISTER: { havePermission: admins.includes(as) } } }),
      },
      logger: world.deps.logger,
    }),
  });
  return { world, deps };
}

const call = (deps: Deps, as: string, name: string, payload: unknown = {}): Promise<ApiResponse> =>
  handleApiRequest(deps, { accountId: as }, name, payload);

async function adminLoad(s: ReturnType<typeof setup>, payload: unknown = {}): Promise<void> {
  const r = await call(s.deps(ADMIN_ID), ADMIN_ID, 'loadDemoData', payload);
  if (!r.ok) throw new Error(r.error.message);
}

describe('only Jira administrators may use the demo environment', () => {
  it.each([
    ['an editor', EDITOR_ID],
    ['a viewer', VIEWER_ID],
  ])('%s is refused for status, load and reset, and nothing changes', async (_n, who) => {
    const s = setup();
    await adminLoad(s);
    const rows = s.world.commitments.size;
    const audit = s.world.audit.length;
    for (const name of ['getDemoStatus', 'loadDemoData', 'resetDemoData']) {
      const r = await call(s.deps(who), who, name, { confirm: true });
      expect(!r.ok && r.error.code, name).toBe('FORBIDDEN');
    }
    expect(s.world.commitments.size).toBe(rows);
    expect(s.world.audit.length).toBe(audit);
  });

  it('claiming to be the administrator in the payload changes nothing', async () => {
    const s = setup();
    const forged = {
      accountId: ADMIN_ID,
      caller: { accountId: ADMIN_ID },
      isAdmin: true,
      role: 'admin',
      confirm: true,
    };
    for (const name of ['loadDemoData', 'resetDemoData', 'getDemoStatus']) {
      const r = await call(s.deps(EDITOR_ID), EDITOR_ID, name, forged);
      expect(!r.ok && r.error.code, name).toBe('FORBIDDEN');
    }
    expect(s.world.commitments.size).toBe(0);
  });

  it('an anonymous or malformed caller is refused', async () => {
    const s = setup();
    for (const as of [null, '', 42, { accountId: ADMIN_ID }]) {
      const r = await handleApiRequest(s.deps(ADMIN_ID), { accountId: as }, 'loadDemoData', {});
      expect(r.ok).toBe(false);
    }
    expect(s.world.commitments.size).toBe(0);
  });

  it('when Jira cannot confirm the administrator, the answer is no', async () => {
    const s = setup([]);
    const r = await call(s.deps(ADMIN_ID), ADMIN_ID, 'loadDemoData');
    expect(!r.ok && r.error.code).toBe('FORBIDDEN');
  });
});

describe('the client cannot choose what is synthetic, who owns it, or what is removed', () => {
  it('load ignores owners, ids and markers in the payload', async () => {
    const s = setup();
    await adminLoad(s, {
      owners: { 'C-101': 'acct-evil' },
      ownerAccountId: 'acct-evil',
      generation: 7,
      isSynthetic: false,
      ids: ['x'],
    });
    expect(s.world.commitments.size).toBe(5);
    for (const c of s.world.commitments.values()) {
      expect(c.ownerAccountId).toBe(ADMIN_ID);
      expect(c.isSynthetic).toBe(true);
      expect(c.id).toBe(demoCommitmentId(c.reference ?? '', 0));
    }
  });

  it('a commitment created with isSynthetic and a demo reference is genuine, and blocks the demo', async () => {
    const s = setup();
    const created = await call(s.deps(EDITOR_ID), EDITOR_ID, 'createCommitment', {
      commitment: {
        customerName: 'Acme Health',
        title: 'Scheduled PDF reports',
        dueDate: '2027-01-31',
        arr: 1_000_000,
        ownerAccountId: 'acct-owner-1',
        sourceRef: 'MSA',
        isSynthetic: true,
        reference: 'C-105',
        id: demoCommitmentId('C-101'),
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    const real = [...s.world.commitments.values()][0];
    expect(real?.isSynthetic).toBe(false);
    expect(real?.id).not.toBe(demoCommitmentId('C-101'));
    expect(real?.reference).toBe('C-101');

    const load = await call(s.deps(ADMIN_ID), ADMIN_ID, 'loadDemoData');
    expect(!load.ok && load.error.code).toBe('CONFLICT');
    const reset = await call(s.deps(ADMIN_ID), ADMIN_ID, 'resetDemoData', {
      confirm: true,
      ids: [real?.id],
    });
    expect(reset.ok).toBe(true);
    expect(s.world.commitments.size).toBe(1);
    expect(s.world.commitments.get(real?.id ?? '')?.isSynthetic).toBe(false);
  });

  it('a CSV import cannot create synthetic rows', async () => {
    const s = setup();
    const text = [
      'Customer,Promise,Contract date,ARR (USD),Consequence,Owner,Grace days,isSynthetic,reference',
      'Acme Health,Scheduled PDF reports,2027-01-31,"$240,000",Renewal at risk,acct-owner-1,0,true,C-105',
    ].join('\n');
    const r = await call(s.deps(EDITOR_ID), EDITOR_ID, 'commitImport', {
      text,
      mapping: { isSynthetic: 7, reference: 8 },
    });
    expect(r.ok).toBe(true);
    expect(s.world.commitments.size).toBe(1);
    for (const c of s.world.commitments.values()) {
      expect(c.isSynthetic).toBe(false);
      expect(c.reference).toBe('C-101');
    }
  });

  it('reset requires the confirmation flag and never takes a list of records from the client', async () => {
    const s = setup();
    await adminLoad(s);
    const unconfirmed = await call(s.deps(ADMIN_ID), ADMIN_ID, 'resetDemoData', {});
    expect(!unconfirmed.ok && unconfirmed.error.code).toBe('VALIDATION_FAILED');
    expect(s.world.commitments.size).toBe(5);
  });
});

describe('demo data keeps every confidentiality rule', () => {
  it('a viewer receives no ARR for demo rows; an editor does', async () => {
    const s = setup();
    await adminLoad(s);
    for (const name of ['listCommitments', 'getLedgerView', 'getRiskQueue']) {
      const asViewer = JSON.stringify(await call(s.deps(VIEWER_ID), VIEWER_ID, name, {}));
      for (const v of DEMO_ARR) expect(asViewer, name).not.toContain(v);
      expect(asViewer, name).not.toMatch(/240,000|180,000|95,000|60,000/);
    }
    const asEditor = JSON.stringify(
      await call(s.deps(EDITOR_ID), EDITOR_ID, 'listCommitments', {}),
    );
    expect(asEditor).toContain('24000000');
  });

  it('no response totals ARR across commitments', async () => {
    const s = setup();
    await adminLoad(s);
    for (const name of ['getLedgerView', 'getRiskQueue', 'getDemoStatus']) {
      const body = JSON.stringify(await call(s.deps(ADMIN_ID), ADMIN_ID, name, {}));
      // 240,000 + 180,000 + 95,000 + 60,000 (all) or any at-risk subset sum.
      expect(body, name).not.toMatch(/575,000|57500000|420,000|42000000/);
      expect(body, name).not.toMatch(/"(totalArr|arrTotal|exposure)"/i);
    }
  });

  it('demo status and results contain no commercial data', async () => {
    const s = setup();
    const load = await call(s.deps(ADMIN_ID), ADMIN_ID, 'loadDemoData');
    const status = await call(s.deps(ADMIN_ID), ADMIN_ID, 'getDemoStatus');
    for (const body of [JSON.stringify(load), JSON.stringify(status)]) {
      for (const v of DEMO_ARR) expect(body).not.toContain(v);
      expect(body).not.toMatch(/Acme Health|Globex|Initech|Umbrella|Termination/);
    }
  });
});
