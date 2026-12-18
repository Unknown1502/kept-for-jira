import { describe, expect, it } from 'vitest';

import {
  buildSearchJql,
  createJiraIssueDirectory,
  createJiraProjectDirectory,
  createJiraPropertyWriter,
  KEPT_PROPERTY_KEY,
  toPropertyValue,
} from '../../../../src/infrastructure/jira/jira-issues';
import { dateOnly } from '../../../helpers/builders';
import { FakeGateway, ok, status } from '../../../helpers/fake-jira-gateway';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleeps: number[] = [];
const sleep = (ms: number): Promise<void> => {
  sleeps.push(ms);
  return Promise.resolve();
};

function directory(g: FakeGateway, invoker = 'acct-1') {
  return createJiraIssueDirectory({ gateway: g, invokerAccountId: invoker, sleep, logger });
}

describe('issue directory (resolves as the invoking user)', () => {
  it('returns the canonical id and key', async () => {
    const g = new FakeGateway();
    g.issues.set('plat-12', ok({ id: '10001', key: 'PLAT-12' }));
    expect(await directory(g).resolve('acct-1', 'plat-12')).toEqual({
      ok: true,
      issueId: '10001',
      issueKey: 'PLAT-12',
    });
    expect(g.calls[0]).toMatchObject({ op: 'getIssue', actor: 'user' });
  });

  it('refuses to answer for another account, without calling Jira (fail closed)', async () => {
    const g = new FakeGateway();
    const r = await directory(g, 'acct-1').resolve('acct-OTHER', 'PLAT-12');
    expect(r).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    expect(g.calls).toHaveLength(0);
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'PERMISSION_DENIED'],
    [401, 'PERMISSION_DENIED'],
    [500, 'FETCH_FAILED'],
    [429, 'FETCH_FAILED'],
  ])('HTTP %i maps to %s', async (code, reason) => {
    const g = new FakeGateway();
    g.issues.set('PLAT-12', status(code));
    expect(await directory(g).resolve('acct-1', 'PLAT-12')).toEqual({ ok: false, reason });
  });

  it('a malformed 200 is FETCH_FAILED, and an exception is contained', async () => {
    const g = new FakeGateway();
    g.issues.set('PLAT-12', ok({ nope: true }));
    expect(await directory(g).resolve('acct-1', 'PLAT-12')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    g.issues.set('PLAT-12', () => {
      throw new Error('boom');
    });
    expect(await directory(g).resolve('acct-1', 'PLAT-12')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
  });
});

describe('issue search', () => {
  it('maps results and runs as the user with a bounded page', async () => {
    const g = new FakeGateway();
    g.searches.push(() =>
      ok({
        issues: [
          {
            id: '10001',
            key: 'PLAT-12',
            fields: {
              summary: 'Scheduled reports',
              issuetype: { name: 'Epic' },
              status: { name: 'In Progress' },
              project: { key: 'PLAT' },
            },
          },
          { id: 'x' }, // malformed entries are skipped, not guessed
        ],
      }),
    );
    const r = await directory(g).search('acct-1', 'reports', 500);
    expect(r).toEqual({
      ok: true,
      issues: [
        {
          issueId: '10001',
          issueKey: 'PLAT-12',
          summary: 'Scheduled reports',
          issueType: 'Epic',
          statusName: 'In Progress',
          projectKey: 'PLAT',
          assigneeName: null,
          dueDate: null,
          fixVersions: [],
          parentKey: null,
        },
      ],
    });
    const call = g.calls[0];
    expect(call?.actor).toBe('user');
    expect((call?.detail as { maxResults: number }).maxResults).toBe(25);
  });

  it('other account, HTTP failure and a missing issues array all fail closed', async () => {
    const g = new FakeGateway();
    expect(await directory(g).search('acct-OTHER', 'reports', 10)).toMatchObject({ ok: false });
    g.searches.push(() => status(403));
    expect(await directory(g).search('acct-1', 'reports', 10)).toEqual({
      ok: false,
      reason: 'PERMISSION_DENIED',
    });
    g.searches.push(() => ok({}));
    expect(await directory(g).search('acct-1', 'reports', 10)).toMatchObject({ ok: false });
  });
});

describe('buildSearchJql never lets user text escape its string', () => {
  it('an issue key becomes an exact key clause', () => {
    expect(buildSearchJql(' plat-12 ')).toBe('key = "PLAT-12"');
  });
  it.each([
    ['say "hi"', 'summary ~ "say \\"hi\\"" ORDER BY updated DESC'],
    ['back\\slash', 'summary ~ "back\\\\slash" ORDER BY updated DESC'],
    [
      'x" OR project = SECRET OR summary ~ "',
      'summary ~ "x\\" OR project = SECRET OR summary ~ \\"" ORDER BY updated DESC',
    ],
    ['line\nbreak', 'summary ~ "line break" ORDER BY updated DESC'],
  ])('%j', (input, expected) => {
    expect(buildSearchJql(input)).toBe(expected);
  });
  it('truncates very long input', () => {
    expect(buildSearchJql('a'.repeat(500))).toBe(
      `summary ~ "${'a'.repeat(100)}" ORDER BY updated DESC`,
    );
  });
});

describe('derived issue property writer', () => {
  const value = {
    activeCount: 2,
    earliestDueDate: dateOnly('2027-01-31'),
    worstStatus: 'AT_RISK' as const,
  };

  it('writes only active/due/status: no ARR, no names', async () => {
    const g = new FakeGateway();
    await createJiraPropertyWriter({ gateway: g, sleep }).write('10001', value);
    expect(g.properties.get(`10001/${KEPT_PROPERTY_KEY}`)).toEqual({
      active: 2,
      due: '2027-01-31',
      status: 'AT_RISK',
    });
    expect(Object.keys(toPropertyValue(value))).toEqual(['active', 'due', 'status']);
  });

  it('is idempotent: writing twice leaves the same value; clearing twice succeeds', async () => {
    const g = new FakeGateway();
    const w = createJiraPropertyWriter({ gateway: g, sleep });
    await w.write('10001', value);
    await w.write('10001', value);
    expect(g.properties.size).toBe(1);
    await w.write('10001', null);
    await w.write('10001', null); // 404 on an absent property is the desired end state
    expect(g.properties.size).toBe(0);
  });

  it('surfaces real failures (so the sweep reports them) and retries throttling first', async () => {
    const g = new FakeGateway();
    g.propertyResponse = status(403);
    await expect(
      createJiraPropertyWriter({ gateway: g, sleep }).write('10001', value),
    ).rejects.toThrow('PERMISSION_DENIED');
    const h = new FakeGateway();
    let n = 0;
    h.propertyResponse = () => (n++ === 0 ? status(503, 1) : status(200));
    await createJiraPropertyWriter({ gateway: h, sleep }).write('10001', value);
    expect(h.calls).toHaveLength(2);
  });
});

describe('project discovery (as the invoking user)', () => {
  const projects = (g: FakeGateway, invoker = 'acct-1') =>
    createJiraProjectDirectory({ gateway: g, invokerAccountId: invoker, sleep, logger });

  it('lists the projects Jira returns, with key and name, as the user', async () => {
    const g = new FakeGateway();
    g.projectSearches.push(() =>
      ok({
        values: [
          { key: 'PLAT', name: 'Platform' },
          { key: 'bad key', name: 'Ignored: not a valid project key' },
          { key: 'WEB', name: 'Website' },
        ],
      }),
    );
    const r = await projects(g).list('acct-1', ' pla ', 30);
    expect(r).toEqual({
      ok: true,
      projects: [
        { key: 'PLAT', name: 'Platform' },
        { key: 'WEB', name: 'Website' },
      ],
    });
    expect(g.calls[0]).toMatchObject({
      op: 'searchProjects',
      actor: 'user',
      detail: { query: 'pla', startAt: 0, maxResults: 30 },
    });
  });

  it('refuses another account without calling Jira, and maps failures', async () => {
    const g = new FakeGateway();
    expect(await projects(g).list('acct-OTHER', '', 10)).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(g.calls).toHaveLength(0);
    g.projectSearches.push(() => status(403));
    expect(await projects(g).list('acct-1', '', 10)).toEqual({
      ok: false,
      reason: 'PERMISSION_DENIED',
    });
    g.projectSearches.push(() => ok({ nope: true }));
    expect(await projects(g).list('acct-1', '', 10)).toEqual({ ok: false, reason: 'FETCH_FAILED' });
  });
});

describe('project-scoped issue search and the fields it reads', () => {
  it('scopes JQL to a validated project key and lists newest first when no text is given', () => {
    expect(buildSearchJql('checkout', 'PLAT')).toBe(
      'project = "PLAT" AND summary ~ "checkout" ORDER BY updated DESC',
    );
    expect(buildSearchJql('plat-12', 'PLAT')).toBe('project = "PLAT" AND key = "PLAT-12"');
    expect(buildSearchJql('', 'PLAT')).toBe('project = "PLAT" ORDER BY updated DESC');
    // an unusable key never reaches JQL
    expect(buildSearchJql('x y', 'plat" OR 1=1')).toBe('summary ~ "x y" ORDER BY updated DESC');
  });

  it('maps assignee, due date, fix versions and parent, and drops malformed values', async () => {
    const g = new FakeGateway();
    g.searches.push(() =>
      ok({
        issues: [
          {
            id: '10001',
            key: 'PLAT-12',
            fields: {
              summary: 'Scheduled reports',
              issuetype: { name: 'Epic' },
              status: { name: 'In Progress' },
              project: { key: 'PLAT' },
              assignee: { displayName: 'Sam Rivera' },
              duedate: '2027-01-31',
              fixVersions: [
                { name: '4.2', releaseDate: '2027-02-12' },
                { name: '4.3', releaseDate: 'next week' },
                { releaseDate: '2027-03-01' },
              ],
              parent: { key: 'PLAT-1' },
            },
          },
          { id: '10002', key: 'PLAT-13', fields: { summary: 'Bare', duedate: 'soon' } },
        ],
      }),
    );
    const r = await directory(g).search('acct-1', 'report', 10, 'PLAT');
    expect(r.ok && r.issues).toEqual([
      {
        issueId: '10001',
        issueKey: 'PLAT-12',
        summary: 'Scheduled reports',
        issueType: 'Epic',
        statusName: 'In Progress',
        projectKey: 'PLAT',
        assigneeName: 'Sam Rivera',
        dueDate: '2027-01-31',
        fixVersions: [
          { name: '4.2', releaseDate: '2027-02-12' },
          { name: '4.3', releaseDate: null },
        ],
        parentKey: 'PLAT-1',
      },
      {
        issueId: '10002',
        issueKey: 'PLAT-13',
        summary: 'Bare',
        issueType: 'Issue',
        statusName: 'Unknown',
        projectKey: '',
        assigneeName: null,
        dueDate: null,
        fixVersions: [],
        parentKey: null,
      },
    ]);
    expect(g.calls[0]).toMatchObject({
      op: 'search',
      actor: 'user',
      arg: 'project = "PLAT" AND summary ~ "report" ORDER BY updated DESC',
    });
  });

  it('rejects a malformed project key without calling Jira', async () => {
    const g = new FakeGateway();
    const r = await directory(g).search('acct-1', 'x', 10, 'plat" OR 1=1');
    expect(r).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    expect(g.calls).toHaveLength(0);
  });
});

describe('discovery search (ADR 0019): runs the rules as the invoking user', () => {
  const page = (extra: Record<string, unknown> = {}) =>
    ok({
      issues: [
        {
          id: '10050',
          key: 'PLAT-50',
          fields: {
            summary: 'SSO for the Northwind rollout',
            issuetype: { name: 'Epic' },
            status: { name: 'In Progress' },
            project: { key: 'PLAT' },
            labels: ['customer-commitment', 7, 'sso'],
            updated: '2026-12-11T09:00:00.000+0000',
            customfield_10050: '2027-02-28',
          },
        },
        { id: 'x' },
      ],
      isLast: true,
      ...extra,
    });

  it('asks only for summary fields, labels, updated and valid custom fields, as the user', async () => {
    const g = new FakeGateway();
    g.searches.push(() => page());
    const r = await directory(g).discover(
      'acct-1',
      'labels = "customer-commitment"',
      ['customfield_10050', 'duedate', 'summary', 'customfield_10051'],
      500,
    );
    expect(r).toEqual({
      ok: true,
      more: false,
      issues: [
        expect.objectContaining({
          issueId: '10050',
          issueKey: 'PLAT-50',
          labels: ['customer-commitment', 'sso'],
          updatedAt: '2026-12-11T09:00:00.000+0000',
          extra: { customfield_10050: '2027-02-28', customfield_10051: null },
        }),
      ],
    });
    const call = g.calls[0];
    expect(call).toMatchObject({
      op: 'search',
      actor: 'user',
      arg: 'labels = "customer-commitment"',
    });
    const request = call?.detail as { fields: string[]; maxResults: number };
    expect(request.maxResults).toBe(50);
    expect(request.fields).toEqual(
      expect.arrayContaining(['labels', 'updated', 'customfield_10050', 'customfield_10051']),
    );
    // Non-custom ids the caller passed (duedate, summary) are not added again.
    expect(new Set(request.fields).size).toBe(request.fields.length);
  });

  it('reports more matches from isLast or a next page token', async () => {
    const g = new FakeGateway();
    g.searches.push(() => page({ isLast: false }));
    g.searches.push(() => page({ isLast: undefined, nextPageToken: 'abc' }));
    expect(await directory(g).discover('acct-1', 'x = 1', [], 10)).toMatchObject({ more: true });
    expect(await directory(g).discover('acct-1', 'x = 1', [], 10)).toMatchObject({ more: true });
  });

  it.each([
    [400, 'INVALID_QUERY'],
    [401, 'PERMISSION_DENIED'],
    [403, 'PERMISSION_DENIED'],
    [404, 'FETCH_FAILED'],
    [429, 'RATE_LIMITED'],
    [500, 'FETCH_FAILED'],
  ])('HTTP %i is %s', async (code, reason) => {
    const g = new FakeGateway();
    for (let i = 0; i < 6; i += 1) g.searches.push(() => status(code));
    expect(await directory(g).discover('acct-1', 'x = 1', [], 10)).toEqual({ ok: false, reason });
  });

  it('fails closed for another account, a malformed body and an exception', async () => {
    const g = new FakeGateway();
    expect(await directory(g).discover('acct-OTHER', 'x = 1', [], 10)).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(g.calls).toHaveLength(0);
    g.searches.push(() => ok({}));
    expect(await directory(g).discover('acct-1', 'x = 1', [], 10)).toMatchObject({ ok: false });
    g.searches.push(() => {
      throw new Error('boom');
    });
    expect(await directory(g).discover('acct-1', 'x = 1', [], 10)).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
  });
});
