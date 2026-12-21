/**
 * One Forge resolver serves the Kept page, the Jira issue panel and the JSM portal panel. These
 * tests call the API the way the resolver does, with the platform-supplied module, and prove that a
 * caller can only run the functions of the module it is really in. A JSM portal customer is the case
 * that matters most: they may decide their own acceptance request and must see nothing else.
 */
import { describe, expect, it } from 'vitest';

import { API_FUNCTIONS, handleApiRequest, modulesAllowedFor } from '../../src/application/api';
import type { ApiResponse, ModuleKind } from '../../src/application/api';
import { recomputeCommitment } from '../../src/application/recompute';
import { extensionTypeOf, moduleFrom } from '../../src/functions/resolver';
import type { FakeWorld } from '../helpers/fakes';
import {
  activeLinkedCommitment,
  CUSTOMER,
  deliveredFacts,
  EDITOR,
  VIEWER,
} from '../helpers/scenario';

const HOST = { issueId: '10001', issueKey: 'PLAT-12' };
const PORTAL_ONLY = ['getPortalAcceptance', 'confirmDelivery', 'reportGap'];
const ISSUE_ONLY = ['getIssueContext', 'simulateSlip'];

async function deliveredWorld(): Promise<{
  world: FakeWorld;
  commitmentId: string;
  requestKey: string;
}> {
  const s = await activeLinkedCommitment({ arr: 24_000_000 });
  s.world.behaviour.facts = () => deliveredFacts(s.world);
  const r = await recomputeCommitment(s.world.deps, {
    commitmentId: s.commitment.id,
    trigger: 't',
    correlationId: 'c',
  });
  if (!r.ok) throw new Error(r.error.code);
  const requestKey = [...s.world.acceptances.values()][0]?.jsmRequestKey ?? '';
  if (requestKey === '') throw new Error('fixture: no acceptance request');
  return { world: s.world, commitmentId: s.commitment.id, requestKey };
}

const call = (
  world: FakeWorld,
  accountId: string,
  module: unknown,
  name: string,
  payload: unknown = {},
  extras: { host?: unknown; requestKey?: unknown } = {},
): Promise<ApiResponse> =>
  handleApiRequest(
    world.deps,
    { accountId, module },
    name,
    payload,
    extras.host ?? null,
    extras.requestKey ?? null,
  );

/** A payload that would be valid for most functions, so a refusal is the module check, not shape. */
const payloadFor = (commitmentId: string): Record<string, unknown> => ({
  id: commitmentId,
  expectedRowVersion: 1,
  query: {},
  delayDays: 7,
  text: 'customer,title\nA,B',
});

describe('which module may run which function', () => {
  it('every function belongs to exactly one module, and only three serve the portal', () => {
    const byModule = new Map<ModuleKind, string[]>();
    for (const name of API_FUNCTIONS) {
      const allowed = modulesAllowedFor(name);
      expect(allowed).toHaveLength(1);
      const module = allowed[0] as ModuleKind;
      byModule.set(module, [...(byModule.get(module) ?? []), name]);
    }
    expect([...(byModule.get('PORTAL') ?? [])].sort()).toEqual([...PORTAL_ONLY].sort());
    expect([...(byModule.get('ISSUE_PANEL') ?? [])].sort()).toEqual([...ISSUE_ONLY].sort());
  });

  it('a function added later, not listed anywhere, is closed to the portal and the panel', () => {
    expect(modulesAllowedFor('someFutureFunction')).toEqual(['GLOBAL_PAGE']);
  });
});

describe('a JSM portal customer', () => {
  it('cannot run any internal function, even as a member of the editor group', async () => {
    const { world, commitmentId } = await deliveredWorld();
    // The worst case: the customer account also happens to be in the configured editor group.
    world.editors.add(CUSTOMER.accountId);
    const commitmentsBefore = world.commitments.size;
    const auditBefore = world.audit.length;

    for (const name of API_FUNCTIONS.filter((n) => !PORTAL_ONLY.includes(n))) {
      const r = await call(world, CUSTOMER.accountId, 'PORTAL', name, payloadFor(commitmentId), {
        host: HOST,
      });
      expect(r, name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      const text = JSON.stringify(r);
      expect(text, name).not.toContain('Acme');
      expect(text, name).not.toContain('24000000');
    }
    // Nothing was created, changed or audited by those calls.
    expect(world.commitments.size).toBe(commitmentsBefore);
    expect(world.audit.length).toBe(auditBefore);
  });

  it('can still read and decide their own acceptance request from the portal', async () => {
    const { world, commitmentId, requestKey } = await deliveredWorld();
    const view = await call(
      world,
      CUSTOMER.accountId,
      'PORTAL',
      'getPortalAcceptance',
      {},
      {
        requestKey,
      },
    );
    expect(view.ok).toBe(true);
    const text = JSON.stringify(view);
    expect(text).not.toContain('24000000');
    expect(text.toLowerCase()).not.toContain('"arr');

    const decided = await call(
      world,
      CUSTOMER.accountId,
      'PORTAL',
      'confirmDelivery',
      {},
      {
        requestKey,
      },
    );
    expect(decided.ok).toBe(true);
    expect(world.commitments.get(commitmentId)?.lifecycleState).toBe('FULFILLED');
  });

  it('a module named in the payload is ignored; only the platform context counts', async () => {
    const { world } = await deliveredWorld();
    const r = await call(world, CUSTOMER.accountId, 'PORTAL', 'listCommitments', {
      module: 'GLOBAL_PAGE',
      preset: 'all',
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });
});

describe('the Kept page and the issue panel', () => {
  it('portal functions are refused outside the portal', async () => {
    const { world, requestKey } = await deliveredWorld();
    for (const module of ['GLOBAL_PAGE', 'ISSUE_PANEL']) {
      for (const name of PORTAL_ONLY) {
        const r = await call(world, CUSTOMER.accountId, module, name, {}, { requestKey });
        expect(r, `${module} ${name}`).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      }
    }
    expect([...world.acceptances.values()][0]?.state).toBe('REQUESTED');
  });

  it('the issue panel runs only its two functions', async () => {
    const { world, commitmentId } = await deliveredWorld();
    const ctx = await call(
      world,
      EDITOR.accountId,
      'ISSUE_PANEL',
      'getIssueContext',
      {},
      {
        host: HOST,
      },
    );
    expect(ctx.ok).toBe(true);
    const ledger = await call(world, EDITOR.accountId, 'ISSUE_PANEL', 'getLedgerView', {
      query: {},
    });
    expect(ledger).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    const view = await call(world, EDITOR.accountId, 'ISSUE_PANEL', 'getCommitmentView', {
      id: commitmentId,
    });
    expect(view).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('the Kept page keeps working for a signed-in Jira user', async () => {
    const { world } = await deliveredWorld();
    const r = await call(world, EDITOR.accountId, 'GLOBAL_PAGE', 'getLedgerView', { query: {} });
    expect(r.ok).toBe(true);
  });
});

describe('JSM request recovery (ADR 0023)', () => {
  const RECOVERY = ['resolveUnknownAcceptance', 'retryRefusedAcceptance'];
  const BODY = {
    action: 'RAISE_NEW',
    reason: 'Checked the service desk: no request exists.',
    acknowledgeDuplicateRisk: true,
  };

  it('is a Kept-page function only, closed to the portal and the issue panel', () => {
    for (const name of RECOVERY) {
      expect(API_FUNCTIONS).toContain(name);
      expect(modulesAllowedFor(name)).toEqual(['GLOBAL_PAGE']);
    }
  });

  it('a portal customer, even in the editor group, and a viewer cannot run it and nothing changes', async () => {
    const { world, commitmentId } = await deliveredWorld();
    world.editors.add(CUSTOMER.accountId);
    const before = JSON.stringify([...world.acceptances.values()]);
    const audit = world.audit.length;
    for (const name of RECOVERY) {
      const payload = { id: commitmentId, ...BODY };
      const portal = await call(world, CUSTOMER.accountId, 'PORTAL', name, payload, { host: HOST });
      expect(portal, name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      const panel = await call(world, EDITOR.accountId, 'ISSUE_PANEL', name, payload, {
        host: HOST,
      });
      expect(panel, name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      const viewer = await call(world, VIEWER.accountId, 'GLOBAL_PAGE', name, payload);
      expect(viewer, name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(JSON.stringify([...world.acceptances.values()])).toBe(before);
    expect(world.audit.length).toBe(audit);
  });

  it('an Editor on the Kept page reaches the use case (a request that is not unknown is refused by it)', async () => {
    const { world, commitmentId } = await deliveredWorld();
    for (const name of RECOVERY) {
      const r = await call(world, EDITOR.accountId, 'GLOBAL_PAGE', name, {
        id: commitmentId,
        ...BODY,
      });
      expect(r.ok, name).toBe(false);
      expect(r, name).not.toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(r, name).not.toMatchObject({ ok: false, error: { code: 'UNKNOWN_FUNCTION' } });
    }
  });
});

describe('fail closed', () => {
  it.each([undefined, null, '', 'global_page', 'jira:globalPage', 'ADMIN', 42, { kind: 'PORTAL' }])(
    'an unknown or missing module (%s) gets nothing, from any function',
    async (module) => {
      const { world, commitmentId } = await deliveredWorld();
      for (const name of API_FUNCTIONS) {
        const r = await call(world, EDITOR.accountId, module, name, payloadFor(commitmentId), {
          host: HOST,
        });
        expect(r, name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      }
    },
  );

  it('a refusal is logged with the function and module only', async () => {
    const { world } = await deliveredWorld();
    await call(world, CUSTOMER.accountId, 'PORTAL', 'getRiskQueue');
    const entry = world.logs.find((l) => l.event === 'api.module_denied');
    expect(entry?.fields).toEqual({ fn: 'getRiskQueue', module: 'PORTAL' });
  });
});

describe('moduleFrom (resolver context)', () => {
  const ctx = (extension: unknown): unknown => ({ accountId: 'a', extension });

  it('maps the three Kept modules from the platform extension type', () => {
    expect(moduleFrom(ctx({ type: 'jira:globalPage' }))).toBe('GLOBAL_PAGE');
    expect(moduleFrom(ctx({ type: 'jira:issueContext', issue: { id: '1', key: 'A-1' } }))).toBe(
      'ISSUE_PANEL',
    );
    expect(moduleFrom(ctx({ type: 'jiraServiceManagement:portalRequestDetail' }))).toBe('PORTAL');
  });

  it.each([
    null,
    undefined,
    {},
    { type: 'jira:adminPage' },
    { type: 'JIRA:GLOBALPAGE' },
    { type: 1 },
    'jira:globalPage',
  ])('anything else (%s) is no module', (extension) => {
    expect(moduleFrom(ctx(extension))).toBeNull();
    expect(moduleFrom(null)).toBeNull();
  });
});

describe('extensionTypeOf (diagnostics only)', () => {
  it('returns a module identifier and nothing else', () => {
    expect(extensionTypeOf({ extension: { type: 'jira:adminPage' } })).toBe('jira:adminPage');
    expect(extensionTypeOf({ extension: { type: '<script>' } })).toBe('none');
    expect(extensionTypeOf({ extension: { type: 'x'.repeat(65) } })).toBe('none');
    expect(extensionTypeOf({})).toBe('none');
    expect(extensionTypeOf(null)).toBe('none');
  });
});
