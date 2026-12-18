/**
 * Stage 3 security tests: the issue panel's identity comes from the platform, ARR never leaves the
 * server for non-editors, and the simulation path cannot write. Run through `handleApiRequest`, the
 * same entry point the resolver uses.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { handleApiRequest } from '../../src/application/api';
import {
  activateCommitment,
  createCommitment,
  linkIssue,
} from '../../src/application/ledger-service';
import { hostIssueFrom } from '../../src/functions/resolver';
import { issue, version } from '../helpers/builders';
import { makeWorld } from '../helpers/fakes';
import type { FakeWorld } from '../helpers/fakes';
import { EDITOR, VIEWER, freshFacts } from '../helpers/scenario';

async function world12(): Promise<FakeWorld> {
  const world = makeWorld();
  for (const [key, id] of [
    ['PLAT-12', '10001'],
    ['PLAT-20', '10020'],
  ] as const) {
    world.behaviour.resolvable.set(key, { issueId: id, issueKey: key });
  }
  world.behaviour.facts = () =>
    freshFacts(world, [
      issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [version('4.2', '2027-01-15')] }),
    ]);
  const c = await createCommitment(world.deps, EDITOR, {
    customerName: 'Acme Health',
    title: 'Scheduled reports',
    dueDate: '2027-01-31',
    arr: 24_000_000,
    ownerAccountId: 'acct-owner-1',
  });
  if (!c.ok) throw new Error('fixture');
  await activateCommitment(world.deps, EDITOR, c.value.id, c.value.rowVersion);
  await linkIssue(world.deps, EDITOR, c.value.id, 'PLAT-12', 'PRIMARY');
  return world;
}

const call = (w: FakeWorld, who: string, name: string, payload: unknown, host: unknown) =>
  handleApiRequest(
    w.deps,
    { accountId: who, module: host === null ? 'GLOBAL_PAGE' : 'ISSUE_PANEL' },
    name,
    payload,
    host,
  );

const HOST = { issueId: '10001', issueKey: 'PLAT-12' };

describe('the host issue comes from the platform, never the payload', () => {
  it.each(['getIssueContext', 'simulateSlip'])('%s outside an issue is FORBIDDEN', async (name) => {
    const w = await world12();
    const r = await call(w, EDITOR.accountId, name, { delayDays: 7 }, null);
    expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it.each([
    [{ issueId: 'abc', issueKey: 'PLAT-12' }],
    [{ issueId: '10001', issueKey: 'plat-12' }],
    [{ issueId: '10001; DROP', issueKey: 'PLAT-12' }],
    [{ issueId: '0', issueKey: 'PLAT-12' }],
    [{ issueId: '10001' }],
    ['PLAT-12'],
    [42],
  ])('a malformed host %j is treated as no host', async (host) => {
    const w = await world12();
    const r = await call(w, EDITOR.accountId, 'getIssueContext', {}, host);
    expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  });

  it('issue identifiers in the payload are ignored: the panel cannot be pointed at another issue', async () => {
    const w = await world12();
    const forged = { issueId: '10020', issueKey: 'PLAT-20', id: '10020', delayDays: 5 };
    const ctx = await call(w, EDITOR.accountId, 'getIssueContext', forged, HOST);
    expect(ctx.ok && (ctx.data as { issueKey: string }).issueKey).toBe('PLAT-12');
    const sim = await call(w, EDITOR.accountId, 'simulateSlip', forged, HOST);
    expect(sim.ok && (sim.data as { issueKey: string }).issueKey).toBe('PLAT-12');
  });

  it('no signed-in identity: no access, even with a valid host', async () => {
    const w = await world12();
    for (const who of [undefined, '', 'x'.repeat(200)]) {
      const r = await handleApiRequest(
        w.deps,
        { accountId: who, module: 'ISSUE_PANEL' },
        'getIssueContext',
        {},
        HOST,
      );
      expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
  });

  it('other API functions ignore the host entirely', async () => {
    const w = await world12();
    // The Kept page never receives a host issue; one forged into the call is ignored.
    const r = await handleApiRequest(
      w.deps,
      { accountId: EDITOR.accountId, module: 'GLOBAL_PAGE' },
      'whoAmI',
      {},
      HOST,
    );
    expect(r.ok).toBe(true);
  });
});

describe('hostIssueFrom (resolver context)', () => {
  const ctx = (extension: unknown) => ({ accountId: 'a', extension });

  it('reads id and key only for the jira:issueContext module', () => {
    expect(
      hostIssueFrom(ctx({ type: 'jira:issueContext', issue: { id: '10001', key: 'PLAT-12' } })),
    ).toEqual({ issueId: '10001', issueKey: 'PLAT-12' });
    expect(
      hostIssueFrom(ctx({ type: 'jira:issueContext', issue: { id: 10001, key: 'PLAT-12' } })),
    ).toEqual({ issueId: '10001', issueKey: 'PLAT-12' });
  });

  it.each([
    [ctx({ type: 'jira:globalPage', issue: { id: '1', key: 'A-1' } })], // another module
    [ctx({ issue: { id: '1', key: 'A-1' } })], // no module type
    [ctx({ type: 'jira:issueContext' })],
    [ctx({ type: 'jira:issueContext', issue: null })],
    [ctx({ type: 'jira:issueContext', issue: { id: '1' } })],
    [ctx({ type: 'jira:issueContext', issue: { key: 'A-1' } })],
    [ctx({ type: 'jira:issueContext', issue: { id: {}, key: 'A-1' } })],
    [{ accountId: 'a' }],
    [null],
    [undefined],
    ['nope'],
  ])('fails closed for %j', (context) => {
    expect(hostIssueFrom(context)).toBeNull();
  });

  it('a payload cannot stand in for the context', () => {
    expect(hostIssueFrom({ payload: { issueId: '1', issueKey: 'A-1' } })).toBeNull();
  });
});

describe('ARR never reaches a non-editor on any issue-panel path', () => {
  const secrets = ['"arr"', 'exposedArr', '"exposure"', '24000000', 'Termination'];

  it.each(['getIssueContext', 'simulateSlip'])('%s as a viewer', async (name) => {
    const w = await world12();
    const r = await call(w, VIEWER.accountId, name, { delayDays: 28 }, HOST);
    expect(r.ok).toBe(true);
    const json = JSON.stringify(r);
    for (const s of secrets) expect(json).not.toContain(s);
  });

  it.each(['getIssueContext', 'simulateSlip'])('%s as an editor does carry ARR', async (name) => {
    const w = await world12();
    const r = await call(w, EDITOR.accountId, name, { delayDays: 28 }, HOST);
    expect(JSON.stringify(r)).toContain('24000000');
  });

  it('errors and logs never carry ARR or issue data', async () => {
    const w = await world12();
    w.behaviour.facts = () => {
      throw new Error('jira said PLAT-12 secret-token-xyz 24000000');
    };
    const r = await call(w, VIEWER.accountId, 'getIssueContext', {}, HOST);
    const text = JSON.stringify([r, w.logs]);
    expect(text).not.toContain('secret-token-xyz');
    expect(text).not.toContain('24000000');
  });

  it('invalid simulation input echoes no ARR and no issue fields', async () => {
    const w = await world12();
    const r = await call(w, VIEWER.accountId, 'simulateSlip', { delayDays: 'x', arr: 1 }, HOST);
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', field: 'delayDays' },
    });
    expect(JSON.stringify(r)).not.toContain('PLAT-12');
  });
});

describe('the issue-panel modules contain no write path (static guard)', () => {
  const root = resolve(__dirname, '../..');
  const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
  const code = (p: string) =>
    read(p)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  it('issue-context.ts imports no writer and calls no mutating port method', () => {
    const src = code('src/application/issue-context.ts');
    for (const forbidden of [
      'persistChange',
      'appendAudit',
      'recomputeCommitment',
      'syncIssueProperty',
      'ledger-service',
      // The panel may READ a promise's acceptance state (getByCommitmentCycle) for its chip; it may
      // not import the writers or create/transition one.
      'acceptance-service',
      'acceptance-request',
      '.createIfAbsent',
      'settings-service',
      '.insert(',
      '.update(',
      '.append(',
      '.claim',
      '.settle',
      '.setRiskStatus',
      '.enqueue(',
      '.notifyOwner',
      '.issueProperties',
      '.write(',
      '.add(',
      '.remove(',
      '.markSent',
      '.markFailed',
      'deps.ids(',
      'createRequest',
    ]) {
      expect(src, `must not reference ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('the read modules issue-context depends on for formatting only read', () => {
    // display-settings: the one settings call is a read; portfolio/format/delta/status: no ports.
    const display = code('src/application/display-settings.ts');
    expect(display.match(/deps\.\w+\.\w+\(/g)).toEqual([
      'deps.settings.get(',
      'deps.settings.get(',
    ]);
    for (const file of [
      'src/application/presentation/portfolio.ts',
      'src/application/presentation/format.ts',
      'src/application/presentation/delta.ts',
      'src/application/presentation/status.ts',
    ]) {
      const src = code(file);
      for (const forbidden of ['.set(', '.insert(', '.update(', '.append(', '.write(', '.enqueue('])
        expect(src, `${file} must not reference ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('the simulation domain code is free of I/O', () => {
    for (const file of [
      'src/domain/forecast/simulate-slip.ts',
      'src/domain/forecast/slack-ranking.ts',
    ]) {
      const src = code(file);
      expect(src).not.toMatch(/\bawait\b|\basync\b|Date\.now|new Date\(|Math\.random|fetch\(/);
    }
  });

  it('the panel UI sends no issue identifier to the server', () => {
    const src = code('src/frontend/IssuePanel.tsx');
    expect(src).toContain("callApi<IssueContextView>('getIssueContext')");
    expect(src).toContain("'simulateSlip', { delayDays: days }");
    expect(src).not.toMatch(/issueKey\s*:|issueId\s*:/);
  });
});

describe('simulateCommitmentSlip (the Proof Inspector what-if on the global page)', () => {
  async function withCommitment(): Promise<{ w: FakeWorld; id: string }> {
    const w = await world12();
    const list = await call(w, EDITOR.accountId, 'getLedgerView', {}, null);
    if (!list.ok) throw new Error('fixture');
    const id = (list.data as { rows: { id: string }[] }).rows[0]?.id;
    if (id === undefined) throw new Error('fixture row');
    return { w, id };
  }

  it('moves the commitment’s own linked work, nothing is stored, and the result is marked NOT_SAVED', async () => {
    const { w, id } = await withCommitment();
    const before = JSON.stringify(
      await call(w, EDITOR.accountId, 'getCommitmentView', { id }, null),
    );
    const r = await call(
      w,
      EDITOR.accountId,
      'simulateCommitmentSlip',
      { id, delayDays: 28 },
      null,
    );
    expect(r).toMatchObject({ ok: true, data: { simulation: 'NOT_SAVED', issueKey: 'PLAT-12' } });
    const after = JSON.stringify(
      await call(w, EDITOR.accountId, 'getCommitmentView', { id }, null),
    );
    expect(after).toBe(before);
  });

  it('ignores a forged host and a forged issue in the payload: the issue is the commitment’s own link', async () => {
    const { w, id } = await withCommitment();
    // On the Kept page (where this function runs) with a host issue forged into the call.
    const r = await handleApiRequest(
      w.deps,
      { accountId: EDITOR.accountId, module: 'GLOBAL_PAGE' },
      'simulateCommitmentSlip',
      { id, delayDays: 7, issueKey: 'PLAT-20', issueId: '10020' },
      { issueId: '10020', issueKey: 'PLAT-20' },
    );
    expect(r).toMatchObject({ ok: true, data: { issueKey: 'PLAT-12' } });
  });

  it('as a viewer carries no ARR at all', async () => {
    const { w, id } = await withCommitment();
    const r = await call(
      w,
      VIEWER.accountId,
      'simulateCommitmentSlip',
      { id, delayDays: 14 },
      null,
    );
    expect(r.ok).toBe(true);
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/"arr"|arrText|\$\d|24000000/);
  });

  it('as an editor does carry ARR (so the viewer check above is not vacuous)', async () => {
    const { w, id } = await withCommitment();
    const r = await call(
      w,
      EDITOR.accountId,
      'simulateCommitmentSlip',
      { id, delayDays: 14 },
      null,
    );
    expect(JSON.stringify(r)).toMatch(/arrText/);
  });

  it('refuses an unknown commitment, a commitment with no linked work, and a bad delay', async () => {
    const { w, id } = await withCommitment();
    expect(
      await call(w, EDITOR.accountId, 'simulateCommitmentSlip', { id: 'nope', delayDays: 7 }, null),
    ).toMatchObject({ ok: false });
    expect(
      await call(w, EDITOR.accountId, 'simulateCommitmentSlip', { id, delayDays: 'x' }, null),
    ).toMatchObject({ ok: false, error: { field: 'delayDays' } });
    const bare = await createCommitment(w.deps, EDITOR, {
      customerName: 'Initech',
      title: 'No work yet',
      dueDate: '2027-03-01',
      ownerAccountId: 'acct-owner-1',
    });
    if (!bare.ok) throw new Error('fixture');
    expect(
      await call(
        w,
        EDITOR.accountId,
        'simulateCommitmentSlip',
        { id: bare.value.id, delayDays: 7 },
        null,
      ),
    ).toMatchObject({ ok: false, error: { field: 'commitment' } });
  });
});

describe('the four state dimensions on the issue panel', () => {
  it('carries lifecycle, acceptance and the linked work with Jira’s status words', async () => {
    const w = await world12();
    const r = await call(w, EDITOR.accountId, 'getIssueContext', {}, HOST);
    if (!r.ok) throw new Error('fixture');
    const row = (r.data as { commitments: Record<string, unknown>[] }).commitments[0];
    expect(row).toMatchObject({
      lifecycle: { label: 'Active' },
      acceptance: 'Not requested',
    });
    expect((row as { jira: { key: string }[] }).jira.map((j) => j.key)).toEqual(['PLAT-12']);
  });

  it('a viewer gets the dimensions and still no ARR', async () => {
    const w = await world12();
    const r = await call(w, VIEWER.accountId, 'getIssueContext', {}, HOST);
    if (!r.ok) throw new Error('fixture');
    const row = (r.data as { commitments: Record<string, unknown>[] }).commitments[0];
    expect(row).toHaveProperty('acceptance');
    expect(row).not.toHaveProperty('arr');
    expect(row).not.toHaveProperty('arrText');
  });
});
