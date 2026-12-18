import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../../src/application/api';
import {
  approveDiscoveryCandidate,
  decideDiscoveryCandidate,
  DISCOVERY_LIMIT,
  getDiscoveryInbox,
} from '../../../src/application/discovery';
import type { DiscoveryCandidate, DiscoveryInbox } from '../../../src/application/discovery';
import { DISCOVERY_RULES_KEY } from '../../../src/application/discovery-rules';
import type { DiscoveryRules } from '../../../src/application/discovery-rules';
import { createCommitment } from '../../../src/application/ledger-service';
import type { Caller, DiscoveredIssue } from '../../../src/application/ports';
import { reevaluateCommitment } from '../../../src/application/reevaluate';
import type { Result } from '../../../src/domain/shared/result';
import { makeWorld } from '../../helpers/fakes';
import type { FakeWorld } from '../../helpers/fakes';
import { guardDeps } from '../../helpers/readonly-deps';
import { activeLinkedCommitment, ADMIN, EDITOR, freshFacts, VIEWER } from '../../helpers/scenario';
import { issue, version } from '../../helpers/builders';

const CONTRACT = 'customfield_10050';
const CUSTOMER_FIELD = 'customfield_10051';

function rules(overrides: Partial<DiscoveryRules> = {}): DiscoveryRules {
  return {
    enabled: true,
    label: 'customer-commitment',
    projectKeys: ['PLAT'],
    issueTypes: [],
    contractDateField: CONTRACT,
    customerField: CUSTOMER_FIELD,
    jql: null,
    ...overrides,
  };
}

function configure(world: FakeWorld, overrides: Partial<DiscoveryRules> = {}): void {
  world.settings.set(DISCOVERY_RULES_KEY, JSON.stringify(rules(overrides)));
}

function found(overrides: Partial<DiscoveredIssue> = {}): DiscoveredIssue {
  return {
    issueId: '10050',
    issueKey: 'PLAT-50',
    summary: 'SSO for the Northwind rollout',
    issueType: 'Epic',
    statusName: 'In Progress',
    projectKey: 'PLAT',
    assigneeName: 'Dana',
    dueDate: null,
    fixVersions: [],
    parentKey: null,
    labels: ['customer-commitment'],
    updatedAt: '2026-12-11T09:00:00.000Z',
    extra: { [CONTRACT]: '2027-02-28', [CUSTOMER_FIELD]: { value: 'Northwind' } },
    ...overrides,
  };
}

/** A world with discovery configured and PLAT-50 visible to Jira search and to resolve. */
function discoveryWorld(issues: DiscoveredIssue[] = [found()]): FakeWorld {
  const world = makeWorld();
  configure(world);
  world.behaviour.discovery = issues;
  for (const i of issues) {
    world.behaviour.resolvable.set(i.issueKey, { issueId: i.issueId, issueKey: i.issueKey });
  }
  return world;
}

const FORM = {
  customerName: 'Northwind',
  title: 'SSO for the Northwind rollout',
  dueDate: '2027-02-28',
  ownerAccountId: 'acct-owner-1',
  sourceRef: 'Order form 7.1',
};

function value<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function inbox(world: FakeWorld, caller: Caller = EDITOR): Promise<DiscoveryInbox> {
  return value(await getDiscoveryInbox(world.deps, caller));
}

async function candidate(world: FakeWorld, key = 'PLAT-50'): Promise<DiscoveryCandidate> {
  const c = (await inbox(world)).candidates.find((x) => x.issueKey === key);
  if (c === undefined) throw new Error(`${key} not in the inbox`);
  return c;
}

const approve = (
  world: FakeWorld,
  payload: Record<string, unknown> = {},
  caller: Caller = EDITOR,
) =>
  approveDiscoveryCandidate(world.deps, caller, {
    issueKey: 'PLAT-50',
    commitment: FORM,
    activate: true,
    ...payload,
  });

const decide = (world: FakeWorld, payload: Record<string, unknown>, caller: Caller = EDITOR) =>
  decideDiscoveryCandidate(world.deps, caller, { issueKey: 'PLAT-50', ...payload });

const auditTypes = (world: FakeWorld) => world.audit.map((e) => e.type);

describe('getDiscoveryInbox: configuration and failure states', () => {
  it('is NOT_CONFIGURED without rules, and does not search Jira', async () => {
    const world = makeWorld();
    const box = await inbox(world);
    expect(box).toMatchObject({ state: 'NOT_CONFIGURED', candidates: [], rules: [] });
    expect(box.message).toMatch(/administrator/);
    expect(world.discoveryCalls).toHaveLength(0);
  });

  it('is NOT_CONFIGURED when discovery is switched off, and still describes the rules', async () => {
    const world = makeWorld();
    configure(world, { enabled: false });
    const box = await inbox(world);
    expect(box.state).toBe('NOT_CONFIGURED');
    expect(box.message).toMatch(/switched off/);
    expect(box.rules.length).toBeGreaterThan(0);
    expect(world.discoveryCalls).toHaveLength(0);
  });

  it('treats unreadable stored rules as not configured rather than guessing', async () => {
    const world = makeWorld();
    world.settings.set(DISCOVERY_RULES_KEY, '{not json');
    expect((await inbox(world)).state).toBe('NOT_CONFIGURED');
    world.settings.set(DISCOVERY_RULES_KEY, JSON.stringify({ enabled: true, label: 'a b' }));
    expect((await inbox(world)).state).toBe('NOT_CONFIGURED');
    expect(world.discoveryCalls).toHaveLength(0);
  });

  it.each(['INVALID_QUERY', 'PERMISSION_DENIED', 'RATE_LIMITED', 'FETCH_FAILED'] as const)(
    'is UNAVAILABLE with an explanation and no candidates when Jira reports %s',
    async (reason) => {
      const world = discoveryWorld();
      world.behaviour.discovery = reason;
      const box = await inbox(world);
      expect(box).toMatchObject({ state: 'UNAVAILABLE', candidates: [], more: false });
      expect(box.message).not.toBeNull();
      expect(world.logs).toContainEqual({
        level: 'warn',
        event: 'discovery.search_failed',
        fields: { reason },
      });
    },
  );

  it('is for editors only: a viewer is refused before Jira is searched', async () => {
    const world = discoveryWorld();
    const r = await getDiscoveryInbox(world.deps, VIEWER);
    expect(r.ok ? 'ok' : r.error.code).toBe('FORBIDDEN');
    expect(world.discoveryCalls).toHaveLength(0);
  });

  it('says whether the caller may change the rules (Jira administrators only)', async () => {
    const world = discoveryWorld();
    expect((await inbox(world)).canConfigure).toBe(false);
    world.editors.add(ADMIN.accountId);
    expect((await inbox(world, ADMIN)).canConfigure).toBe(true);
  });
});

describe('getDiscoveryInbox: candidates', () => {
  it('runs the rules as the person opening the inbox, asking only for the mapped fields', async () => {
    const world = discoveryWorld();
    await inbox(world);
    expect(world.discoveryCalls).toEqual([
      {
        who: EDITOR.accountId,
        jql: expect.stringContaining('labels = "customer-commitment"') as string,
        extraFields: [CONTRACT, CUSTOMER_FIELD],
        limit: DISCOVERY_LIMIT,
      },
    ]);
    expect(world.discoveryCalls[0]?.jql).toContain('project in ("PLAT")');
  });

  it('lists an eligible issue as NEW with the customer, contract date and why it matched', async () => {
    const world = discoveryWorld();
    const c = await candidate(world);
    expect(c).toMatchObject({
      issueId: '10050',
      issueKey: 'PLAT-50',
      status: 'NEW',
      customerReference: 'Northwind',
      contractDate: '2027-02-28',
      contractDateUnreadable: false,
      missing: [],
      trackedBy: [],
      decision: null,
    });
    expect(c.reasons).toEqual([
      'Has the label customer-commitment',
      'Has a promised date in the contract date field',
      'Names a customer in the customer field',
    ]);
  });

  it('never uses the Jira due date as the contract date, and invents no customer', async () => {
    const world = discoveryWorld([found({ dueDate: '2027-01-15', extra: {} })]);
    const c = await candidate(world);
    expect(c.jiraDueDate).toBe('2027-01-15');
    expect(c.contractDate).toBeNull();
    expect(c.customerReference).toBeNull();
    expect(c.missing).toEqual(['CUSTOMER', 'CONTRACT_DATE']);
    expect(c.status).toBe('NEEDS_REVIEW');
  });

  it('flags a contract-date field that holds something other than a date', async () => {
    for (const bad of ['next quarter', '2027-13-45', 20270228, { value: '2027-02-28' }]) {
      const world = discoveryWorld([found({ extra: { [CONTRACT]: bad } })]);
      const c = await candidate(world);
      expect(c.contractDate).toBeNull();
      expect(c.contractDateUnreadable).toBe(true);
      expect(c.missing).toContain('CONTRACT_DATE');
    }
  });

  it('reads a date-time contract field as its date, and select or multi-select customers', async () => {
    const world = discoveryWorld([
      found({
        extra: {
          [CONTRACT]: '2027-02-28T00:00:00.000+0000',
          [CUSTOMER_FIELD]: [{ value: 'Northwind' }, { name: 'Contoso' }, '  ', { other: 1 }],
        },
      }),
    ]);
    const c = await candidate(world);
    expect(c.contractDate).toBe('2027-02-28');
    expect(c.customerReference).toBe('Northwind, Contoso');
  });

  it('with only JQL configured, says the JQL matched and leaves both fields missing', async () => {
    const world = discoveryWorld([found({ labels: [], extra: {} })]);
    configure(world, {
      label: null,
      contractDateField: null,
      customerField: null,
      jql: 'component = Billing',
    });
    const c = await candidate(world);
    expect(c.reasons).toEqual(['Matches the discovery JQL']);
    expect(c.missing).toEqual(['CUSTOMER', 'CONTRACT_DATE']);
    expect(world.discoveryCalls[0]?.extraFields).toEqual([]);
  });

  it('marks an issue already linked to a commitment as ALREADY_TRACKED, naming it', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    configure(world);
    world.behaviour.discovery = [found({ issueId: '10001', issueKey: 'PLAT-12' })];
    const c = await candidate(world, 'PLAT-12');
    expect(c.status).toBe('ALREADY_TRACKED');
    expect(c.trackedBy).toEqual([{ id: commitment.id, reference: commitment.reference }]);
  });

  it('reports when Jira has more matches than the inbox shows', async () => {
    const many = Array.from({ length: DISCOVERY_LIMIT + 1 }, (_, n) =>
      found({ issueId: String(20_000 + n), issueKey: `PLAT-${String(100 + n)}` }),
    );
    const box = await inbox(discoveryWorld(many));
    expect(box.candidates).toHaveLength(DISCOVERY_LIMIT);
    expect(box.more).toBe(true);
  });

  it('is read-only: opening the inbox writes nothing and mints no ids', async () => {
    const world = discoveryWorld([found(), found({ issueId: '10060', issueKey: 'PLAT-60' })]);
    await decide(world, { decision: 'DISMISS' });
    const guarded = guardDeps(world.deps);
    const r = await getDiscoveryInbox(guarded.deps, EDITOR);
    expect(r.ok).toBe(true);
    expect(guarded.violations).toEqual([]);
    expect(guarded.calls).toContain('issueSearch.discover');
    expect(guarded.calls).toContain('settings.getMany');
  });

  it('ignores a corrupt stored decision instead of failing the inbox', async () => {
    const world = discoveryWorld();
    world.settings.set('discovery:10050', '{"state":"EXPLODED"}');
    expect((await candidate(world)).status).toBe('NEW');
    world.settings.set('discovery:10050', 'not json');
    expect((await candidate(world)).status).toBe('NEW');
  });
});

describe('approveDiscoveryCandidate: exactly one commitment per approval', () => {
  it('creates one commitment from the editor form, links the issue as primary and activates it', async () => {
    const world = discoveryWorld();
    const before = world.commitments.size;
    const result = value(await approve(world));
    expect(result).toMatchObject({ linked: true, activated: true, notice: null });
    expect(world.commitments.size).toBe(before + 1);

    const stored = world.commitments.get(result.commitmentId);
    expect(stored).toMatchObject({
      customerName: 'Northwind',
      dueDate: '2027-02-28',
      sourceRef: 'Order form 7.1',
      lifecycleState: 'ACTIVE',
      arr: null,
    });
    const links = [...world.links.values()].filter((l) => l.commitmentId === result.commitmentId);
    expect(links.map((l) => [l.issueKey, l.role])).toEqual([['PLAT-50', 'PRIMARY']]);

    expect(auditTypes(world)).toEqual(
      expect.arrayContaining([
        'COMMITMENT_CREATED',
        'COMMITMENT_ACTIVATED',
        'LINK_ADDED',
        'DISCOVERY_APPROVED',
      ]),
    );
    const approved = world.audit.find((e) => e.type === 'DISCOVERY_APPROVED');
    expect(approved).toMatchObject({
      commitmentId: result.commitmentId,
      actor: EDITOR.accountId,
    });
    expect(JSON.parse(approved?.afterJson ?? 'null')).toEqual({
      issueKey: 'PLAT-50',
      issueId: '10050',
    });

    expect(await candidate(world)).toMatchObject({ status: 'APPROVED' });
  });

  it('hands the new commitment to the existing forecast pipeline', async () => {
    const world = discoveryWorld();
    const { commitmentId } = value(await approve(world));
    world.behaviour.facts = () =>
      freshFacts(world, [
        issue({
          issueId: '10050',
          issueKey: 'PLAT-50',
          fixVersions: [version('5.0', '2027-02-10')],
        }),
      ]);
    const evaluated = value(await reevaluateCommitment(world.deps, EDITOR, commitmentId));
    expect(evaluated.preview).not.toBeNull();
    const stored = world.evaluations.filter((e) => e.commitmentId === commitmentId);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.at(-1)?.status).not.toBe('UNKNOWN');
  });

  it('refuses a second approval of the same issue', async () => {
    const world = discoveryWorld();
    value(await approve(world));
    const again = await approve(world);
    expect(again.ok ? 'ok' : again.error.code).toBe('CONFLICT');
    expect(world.commitments.size).toBe(1);
  });

  it('lets only one of three simultaneous approvals through', async () => {
    const world = discoveryWorld();
    const results = await Promise.all([approve(world), approve(world), approve(world)]);
    expect(results.map((r) => (r.ok ? 'ok' : r.error.code)).sort()).toEqual([
      'CONFLICT',
      'CONFLICT',
      'ok',
    ]);
    expect(world.commitments.size).toBe(1);
    expect(auditTypes(world).filter((t) => t === 'DISCOVERY_APPROVED')).toHaveLength(1);
  });

  it('refuses an issue that is already linked to another commitment', async () => {
    const { world } = await activeLinkedCommitment();
    world.behaviour.resolvable.set('PLAT-12', { issueId: '10001', issueKey: 'PLAT-12' });
    const r = await approve(world, { issueKey: 'PLAT-12' });
    expect(r.ok ? 'ok' : r.error.code).toBe('CONFLICT');
    expect(world.commitments.size).toBe(1);
    expect(world.settings.has('discovery:10001')).toBe(false);
  });

  it('keeps nothing when the form is invalid, and frees the issue for a corrected retry', async () => {
    const world = discoveryWorld();
    const bad = await approve(world, { commitment: { ...FORM, dueDate: '' } });
    expect(bad.ok ? 'ok' : bad.error.code).toBe('VALIDATION_FAILED');
    expect(world.commitments.size).toBe(0);
    expect((await candidate(world)).status).toBe('NEW');
    value(await approve(world));
    expect(world.commitments.size).toBe(1);
  });

  it('invents no contractual data: a missing customer or contract date is refused', async () => {
    const world = discoveryWorld();
    const { customerName: _c, ...noCustomer } = FORM;
    const { dueDate: _d, ...noDate } = FORM;
    for (const form of [noCustomer, noDate]) {
      const r = await approve(world, { commitment: form });
      expect(r.ok ? 'ok' : r.error.code).toBe('VALIDATION_FAILED');
    }
    expect(world.commitments.size).toBe(0);
  });

  it('rejects a missing or malformed commitment form before touching Jira', async () => {
    const world = discoveryWorld();
    for (const commitment of [undefined, null, 'x', [FORM]]) {
      const r = await approve(world, { commitment });
      expect(r.ok ? 'ok' : r.error.field).toBe('commitment');
    }
    expect(world.settings.has('discovery:10050')).toBe(false);
  });

  it('keeps it as a Draft when the editor does not ask to activate', async () => {
    const world = discoveryWorld();
    const r = value(await approve(world, { activate: false }));
    expect(r).toMatchObject({ activated: false, linked: true, notice: null });
    expect(world.commitments.get(r.commitmentId)?.lifecycleState).toBe('DRAFT');
  });

  it('finishes a crashed approval with the commitment it already created, never a copy', async () => {
    const world = discoveryWorld();
    // An approval claimed the issue 20 minutes ago, created its commitment, then crashed.
    const plannedId = '00000000-0000-4000-8000-00000000abcd';
    const orphan = value(await createCommitment(world.deps, EDITOR, FORM, { id: plannedId }));
    world.settings.set(
      'discovery:10050',
      JSON.stringify({
        state: 'APPROVING',
        issueKey: 'PLAT-50',
        by: 'acct-editor-2',
        at: '2026-12-12T11:40:00.000Z',
        reason: null,
        commitmentId: plannedId,
      }),
    );
    expect((await candidate(world)).status).toBe('NEW');

    const r = value(await approve(world));
    expect(r.commitmentId).toBe(orphan.id);
    expect(world.commitments.size).toBe(1);
    expect(r).toMatchObject({ linked: true, activated: true });
    expect((await candidate(world)).status).toBe('APPROVED');
  });

  it('waits for an approval that is still in progress', async () => {
    const world = discoveryWorld();
    world.settings.set(
      'discovery:10050',
      JSON.stringify({
        state: 'APPROVING',
        issueKey: 'PLAT-50',
        by: 'acct-editor-2',
        at: '2026-12-12T11:55:00.000Z',
        reason: null,
        commitmentId: '00000000-0000-4000-8000-00000000abcd',
      }),
    );
    expect((await candidate(world)).status).toBe('APPROVING');
    const r = await approve(world);
    expect(r.ok ? 'ok' : r.error.code).toBe('CONFLICT');
    const d = await decide(world, { decision: 'DISMISS' });
    expect(d.ok ? 'ok' : d.error.code).toBe('CONFLICT');
    expect(world.commitments.size).toBe(0);
  });

  it('may approve a suggestion that was rejected earlier (the editor changed their mind)', async () => {
    const world = discoveryWorld();
    value(await decide(world, { decision: 'REJECT', reason: 'Internal tooling only' }));
    value(await approve(world));
    expect((await candidate(world)).status).toBe('APPROVED');
  });

  it('is refused for viewers, and writes nothing', async () => {
    const world = discoveryWorld();
    const r = await approve(world, {}, VIEWER);
    expect(r.ok ? 'ok' : r.error.code).toBe('FORBIDDEN');
    expect(world.commitments.size).toBe(0);
    expect(world.settings.has('discovery:10050')).toBe(false);
    expect(world.audit).toHaveLength(0);
  });

  it.each([
    ['a deleted issue', 'PLAT-404', 'NOT_FOUND'],
    ['an issue the editor cannot see', 'SECRET-1', 'FORBIDDEN'],
    ['a malformed key', 'plat 50', 'VALIDATION_FAILED'],
  ])('reports %s', async (_label, issueKey, code) => {
    const world = discoveryWorld();
    world.behaviour.resolvable.set('SECRET-1', 'PERMISSION_DENIED');
    const r = await approve(world, { issueKey });
    expect(r.ok ? 'ok' : r.error.code).toBe(code);
    expect(world.commitments.size).toBe(0);
  });
});

describe('decideDiscoveryCandidate: reject, dismiss, reopen', () => {
  it('rejects only with a reason, and records it', async () => {
    const world = discoveryWorld();
    for (const reason of [undefined, '', '  no ']) {
      const r = await decide(world, { decision: 'REJECT', reason });
      expect(r.ok ? 'ok' : r.error.field).toBe('reason');
    }
    const r = value(await decide(world, { decision: 'REJECT', reason: 'Internal tooling only' }));
    expect(r.status).toBe('REJECTED');
    const c = await candidate(world);
    expect(c.status).toBe('REJECTED');
    expect(c.decision).toMatchObject({ by: EDITOR.accountId, reason: 'Internal tooling only' });
    const audit = world.audit.find((e) => e.type === 'DISCOVERY_REJECTED');
    expect(audit).toMatchObject({ commitmentId: null, actor: EDITOR.accountId, beforeJson: null });
    expect(JSON.parse(audit?.afterJson ?? 'null')).toEqual({
      issueKey: 'PLAT-50',
      issueId: '10050',
      state: 'REJECTED',
      reason: 'Internal tooling only',
    });
  });

  it('dismisses without a reason, and reopens a dismissed or rejected suggestion', async () => {
    const world = discoveryWorld();
    expect(value(await decide(world, { decision: 'DISMISS' })).status).toBe('DISMISSED');
    expect((await candidate(world)).status).toBe('DISMISSED');
    expect(value(await decide(world, { decision: 'REOPEN' })).status).toBe('NEW');
    expect((await candidate(world)).decision).toBeNull();
    expect(auditTypes(world)).toEqual(['DISCOVERY_DISMISSED', 'DISCOVERY_REOPENED']);
    expect(JSON.parse(world.audit[1]?.beforeJson ?? 'null')).toEqual({ state: 'DISMISSED' });
  });

  it('only reopens what was rejected or dismissed', async () => {
    const world = discoveryWorld();
    const r = await decide(world, { decision: 'REOPEN' });
    expect(r.ok ? 'ok' : r.error.code).toBe('CONFLICT');
  });

  it('cannot change an approved suggestion', async () => {
    const world = discoveryWorld();
    value(await approve(world));
    for (const decision of ['REJECT', 'DISMISS', 'REOPEN']) {
      const r = await decide(world, { decision, reason: 'Changed my mind' });
      expect(r.ok ? 'ok' : r.error.code).toBe('CONFLICT');
    }
    expect((await candidate(world)).status).toBe('APPROVED');
  });

  it('refuses unknown decisions, non-text or overlong reasons and control characters', async () => {
    const world = discoveryWorld();
    const cases: [Record<string, unknown>, string][] = [
      [{ decision: 'APPROVE' }, 'decision'],
      [{ decision: 'DISMISS', reason: 42 }, 'reason'],
      [{ decision: 'REJECT', reason: 'x'.repeat(501) }, 'reason'],
      [{ decision: 'REJECT', reason: 'Not ours\u0007 really' }, 'reason'],
    ];
    for (const [payload, field] of cases) {
      const r = await decide(world, payload);
      expect(r.ok ? 'ok' : r.error.field).toBe(field);
    }
    expect(world.audit).toHaveLength(0);
  });

  it('keeps line breaks in a reason', async () => {
    const world = discoveryWorld();
    const reason = 'Internal tooling.\nNo customer asked for it.';
    value(await decide(world, { decision: 'REJECT', reason }));
    expect((await candidate(world)).decision?.reason).toBe(reason);
  });

  it('is refused for viewers', async () => {
    const world = discoveryWorld();
    const r = await decide(world, { decision: 'DISMISS' }, VIEWER);
    expect(r.ok ? 'ok' : r.error.code).toBe('FORBIDDEN');
    expect(world.settings.has('discovery:10050')).toBe(false);
  });

  it('loses cleanly to a concurrent decision', async () => {
    const world = discoveryWorld();
    const [a, b] = await Promise.all([
      decide(world, { decision: 'DISMISS' }),
      decide(world, { decision: 'REJECT', reason: 'Internal tooling only' }),
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expect(world.audit).toHaveLength(1);
  });
});

describe('through the API (what the global page calls)', () => {
  const call = (world: FakeWorld, module: string, name: string, payload: unknown = {}) =>
    handleApiRequest(
      world.deps,
      { accountId: EDITOR.accountId, module },
      name,
      payload,
      null,
      null,
    );

  it('lists, approves and decides from the global page, in the usual envelope', async () => {
    const world = discoveryWorld([found(), found({ issueId: '10060', issueKey: 'PLAT-60' })]);
    const box = await call(world, 'GLOBAL_PAGE', 'getDiscoveryInbox');
    expect(box.ok && (box.data as DiscoveryInbox).candidates).toHaveLength(2);
    const approved = await call(world, 'GLOBAL_PAGE', 'approveDiscoveryCandidate', {
      issueKey: 'PLAT-50',
      commitment: FORM,
      activate: true,
    });
    expect(approved.ok).toBe(true);
    const dismissed = await call(world, 'GLOBAL_PAGE', 'decideDiscoveryCandidate', {
      issueKey: 'PLAT-60',
      decision: 'DISMISS',
    });
    expect(dismissed).toEqual({ ok: true, data: { status: 'DISMISSED' } });
    expect(world.commitments.size).toBe(1);
  });

  it.each(['ISSUE_PANEL', 'PORTAL'])(
    'is refused from the %s module before anything runs',
    async (module) => {
      const world = discoveryWorld();
      for (const name of [
        'getDiscoveryInbox',
        'approveDiscoveryCandidate',
        'decideDiscoveryCandidate',
      ]) {
        const r = await call(world, module, name, {
          issueKey: 'PLAT-50',
          commitment: FORM,
          decision: 'DISMISS',
        });
        expect(r.ok ? 'ok' : r.error.code).toBe('FORBIDDEN');
      }
      expect(world.discoveryCalls).toHaveLength(0);
      expect(world.commitments.size).toBe(0);
      expect(world.settings.has('discovery:10050')).toBe(false);
    },
  );
});
