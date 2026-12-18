import { describe, expect, it } from 'vitest';

import type { CommitmentLink } from '../../../../src/application/ports';
import { createJiraIssueEvidence } from '../../../../src/infrastructure/jira/jira-evidence';
import { FakeGateway, ok, status, versionBody } from '../../../helpers/fake-jira-gateway';
import { instant } from '../../../helpers/builders';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

function link(issueId: string, issueKey: string): CommitmentLink {
  return {
    commitmentId: 'c1',
    issueId,
    issueKey,
    role: 'PRIMARY',
    createdAt: instant('2027-01-01T00:00:00.000Z'),
    createdBy: 'u',
    removedAt: null,
    removedBy: null,
  };
}
const reader = (g: FakeGateway, timeZone = 'UTC') =>
  createJiraIssueEvidence({ gateway: g, timeZone, logger, sleep: () => Promise.resolve() });

function body(over: Record<string, unknown> = {}, category = 'indeterminate'): unknown {
  return {
    id: '1',
    key: 'PLAT-1',
    fields: {
      status: { statusCategory: { key: category } },
      assignee: { accountId: 'someone' },
      updated: '2027-02-11T22:30:00.000+0000',
      resolutiondate: null,
      fixVersions: [{ id: '10' }],
      ...over,
    },
  };
}

describe('Jira evidence reader', () => {
  it('reads assignee, last update, resolution and the released flag of each fix version', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body()));
    g.versions.set('10', ok(versionBody('10', '4.2', false)));
    const [e] = await reader(g).read([link('1', 'PLAT-1')]);
    expect(e).toEqual({
      read: 'OK',
      issueId: '1',
      issueKey: 'PLAT-1',
      role: 'PRIMARY',
      assigned: true,
      isResolved: false,
      updatedOn: '2027-02-11',
      fixVersions: [{ id: '10', name: '4.2', released: false }],
    });
  });

  it('asks Jira only for the evidence fields, as the app, and only reads', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ fixVersions: [] })));
    await reader(g).read([link('1', 'PLAT-1')]);
    expect(g.calls.every((c) => c.op === 'getIssue' || c.op === 'getVersion')).toBe(true);
    expect(g.calls.every((c) => c.actor === 'app')).toBe(true);
    expect(g.calls[0]?.detail).toEqual([
      'status',
      'resolutiondate',
      'assignee',
      'updated',
      'fixVersions',
    ]);
  });

  it('reads the update day in the installation time zone, not in UTC', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ fixVersions: [] })));
    const [utc] = await reader(g, 'UTC').read([link('1', 'PLAT-1')]);
    const [tokyo] = await reader(g, 'Asia/Tokyo').read([link('1', 'PLAT-1')]);
    expect(utc?.read === 'OK' && utc.updatedOn).toBe('2027-02-11');
    expect(tokyo?.read === 'OK' && tokyo.updatedOn).toBe('2027-02-12');
  });

  it('null assignee means unassigned; a MISSING assignee key is a failed read, never "unassigned"', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ assignee: null, fixVersions: [] })));
    const missing = body({ fixVersions: [] }) as { fields: Record<string, unknown> };
    delete missing.fields['assignee'];
    g.issues.set('2', ok(missing));
    const [a, b] = await reader(g).read([link('1', 'PLAT-1'), link('2', 'PLAT-2')]);
    expect(a?.read === 'OK' && a.assigned).toBe(false);
    expect(b?.read).toBe('FAILED');
  });

  it('a Done status category, or a resolution date, means resolved', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ fixVersions: [] }, 'done')));
    g.issues.set(
      '2',
      ok(body({ fixVersions: [], resolutiondate: '2027-02-01T10:00:00.000+0000' })),
    );
    const [a, b] = await reader(g).read([link('1', 'PLAT-1'), link('2', 'PLAT-2')]);
    expect(a?.read === 'OK' && a.isResolved).toBe(true);
    expect(b?.read === 'OK' && b.isResolved).toBe(true);
  });

  it('a missing or unparseable updated timestamp is null, not today and not stale', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ updated: 'not a date', fixVersions: [] })));
    const [e] = await reader(g).read([link('1', 'PLAT-1')]);
    expect(e?.read === 'OK' && e.updatedOn).toBeNull();
  });

  it('keeps "not accessible" (403/404) apart from "failed" (500, throttling, bad answer)', async () => {
    const g = new FakeGateway();
    g.issues.set('1', status(403));
    g.issues.set('2', status(404));
    g.issues.set('3', status(500));
    g.issues.set('4', ok('garbage'));
    const out = await reader(g).read([
      link('1', 'A-1'),
      link('2', 'A-2'),
      link('3', 'A-3'),
      link('4', 'A-4'),
    ]);
    expect(out.map((e) => e.read)).toEqual([
      'NOT_ACCESSIBLE',
      'NOT_ACCESSIBLE',
      'FAILED',
      'FAILED',
    ]);
  });

  it('a fix version that cannot be read makes the whole issue FAILED (release state is unknown)', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body()));
    g.versions.set('10', status(500));
    const [e] = await reader(g).read([link('1', 'PLAT-1')]);
    expect(e?.read).toBe('FAILED');
  });

  it('a shared fix version is fetched once for the whole read', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body()));
    g.issues.set('2', ok(body()));
    g.versions.set('10', ok(versionBody('10', '4.2', true)));
    await reader(g).read([link('1', 'PLAT-1'), link('2', 'PLAT-2')]);
    expect(g.calls.filter((c) => c.op === 'getVersion')).toHaveLength(1);
  });

  it('returns results in link order', async () => {
    const g = new FakeGateway();
    g.issues.set('1', ok(body({ fixVersions: [] })));
    g.issues.set('2', status(404));
    const out = await reader(g).read([link('2', 'B-2'), link('1', 'A-1')]);
    expect(out.map((e) => e.issueKey)).toEqual(['B-2', 'A-1']);
  });
});
