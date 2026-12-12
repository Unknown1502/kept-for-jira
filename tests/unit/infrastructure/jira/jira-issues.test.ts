import { describe, expect, it } from 'vitest';

import {
  buildSearchJql,
  createJiraIssueDirectory,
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
