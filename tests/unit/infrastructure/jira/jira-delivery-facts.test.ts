import { describe, expect, it } from 'vitest';

import { previewEvaluation } from '../../../../src/application/reevaluate';
import type { CommitmentLink } from '../../../../src/application/ports';
import {
  createJiraDeliveryFacts,
  jiraTimestampToInstant,
} from '../../../../src/infrastructure/jira/jira-delivery-facts';
import type {
  DeliveryFacts,
  LinkedIssueFact,
} from '../../../../src/domain/forecast/forecast.types';
import {
  FakeGateway,
  issueBody,
  ok,
  status,
  versionBody,
} from '../../../helpers/fake-jira-gateway';
import { activeLinkedCommitment, EDITOR } from '../../../helpers/scenario';
import { instant } from '../../../helpers/builders';

const logs: string[] = [];
const logger = {
  info: (e: string) => logs.push(e),
  warn: (e: string) => logs.push(e),
  error: (e: string) => logs.push(e),
};

function link(
  issueId: string,
  issueKey: string,
  role: 'PRIMARY' | 'SUPPORTING' = 'PRIMARY',
): CommitmentLink {
  return {
    commitmentId: 'c1',
    issueId,
    issueKey,
    role,
    createdAt: instant('2027-01-01T00:00:00.000Z'),
    createdBy: 'u',
    removedAt: null,
    removedBy: null,
  };
}

const sleeps: number[] = [];
function build(gateway: FakeGateway, timeZone = 'UTC') {
  sleeps.length = 0;
  return createJiraDeliveryFacts({
    gateway,
    now: () => instant('2027-01-10T12:00:00.000Z'),
    timeZone,
    logger,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
}

async function readOne(gateway: FakeGateway, l = link('10001', 'PLAT-12'), tz = 'UTC') {
  const facts = await build(gateway, tz).read([l]);
  if (facts.outcome !== 'AVAILABLE') throw new Error('expected AVAILABLE');
  return facts.issues[0] as LinkedIssueFact;
}

describe('jiraTimestampToInstant', () => {
  it('accepts Jira offsets without a colon and rejects garbage', () => {
    expect(jiraTimestampToInstant('2027-01-17T12:34:00.000+0000')).toBe('2027-01-17T12:34:00.000Z');
    expect(jiraTimestampToInstant('2027-01-17T12:34:00.000-0500')).toBe('2027-01-17T17:34:00.000Z');
    expect(jiraTimestampToInstant('yesterday')).toBeNull();
  });
});

describe('Jira delivery facts', () => {
  it('reads an epic: status category, release date from the version resource, open children', async () => {
    const g = new FakeGateway();
    g.issues.set(
      '10001',
      ok(
        issueBody({
          duedate: '2027-02-01',
          // the copy embedded in the issue is deliberately stale: only the version resource counts
          fixVersions: [{ id: '5', name: '4.2', released: false, releaseDate: '2026-01-01' }],
        }),
      ),
    );
    g.versions.set('5', ok(versionBody('5', '4.2', false, '2027-02-12')));
    g.searches.push(() =>
      ok({
        issues: [{ key: 'PLAT-13', fields: { duedate: '2027-02-05', fixVersions: [] } }],
        isLast: true,
      }),
    );
    const fact = await readOne(g);
    expect(fact).toMatchObject({
      availability: 'OK',
      issueId: '10001',
      issueKey: 'PLAT-12',
      projectKey: 'PLAT',
      isDone: false,
      dueDate: '2027-02-01',
      resolutionDate: null,
      openChildCount: 1,
      childrenTruncated: false,
      fixVersions: [{ id: '5', name: '4.2', released: false, releaseDate: '2027-02-12' }],
    });
    expect(g.calls.every((c) => c.op === 'getIssue' || c.actor === 'app')).toBe(true);
    expect(g.calls.find((c) => c.op === 'search')?.arg).toBe(
      'parent = "PLAT-12" AND statusCategory != Done',
    );
  });

  it('a done issue gets its resolution day in the installation time zone and no children query', async () => {
    const g = new FakeGateway();
    g.issues.set(
      '10001',
      ok(issueBody({ category: 'done', resolutiondate: '2027-01-17T23:30:00.000-0500' })),
    );
    const fact = await readOne(g, link('10001', 'PLAT-12'), 'Europe/Berlin');
    expect(fact).toMatchObject({ isDone: true, resolutionDate: '2027-01-18', openChildCount: 0 });
    expect(g.calls.some((c) => c.op === 'search')).toBe(false);
  });

  it('keeps the exact resolution instant (UTC) so a later redelivery can be told from the rejected one', async () => {
    const g = new FakeGateway();
    g.issues.set(
      '10001',
      ok(issueBody({ category: 'done', resolutiondate: '2027-01-17T23:30:00.000-0500' })),
    );
    const fact = await readOne(g);
    expect(fact).toMatchObject({
      resolutionDate: '2027-01-18',
      resolvedAt: '2027-01-18T04:30:00.000Z',
    });
  });

  it('an open issue has no resolution instant', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', ok(issueBody({})));
    g.searches.push(() => ok({ issues: [], isLast: true }));
    const fact = await readOne(g);
    expect(fact).toMatchObject({ isDone: false, resolutionDate: null });
    expect((fact as { resolvedAt?: unknown }).resolvedAt ?? null).toBeNull();
  });

  it('shared versions are fetched once per read even when two links use them', async () => {
    const g = new FakeGateway();
    for (const id of ['10001', '10002']) {
      g.issues.set(
        id,
        ok(issueBody({ id, key: `PLAT-${id.slice(-2)}`, fixVersions: [{ id: '5' }] })),
      );
    }
    g.versions.set('5', ok(versionBody('5', '4.2', false, '2027-02-12')));
    const facts = await build(g).read([link('10001', 'PLAT-01'), link('10002', 'PLAT-02')]);
    expect(facts.outcome).toBe('AVAILABLE');
    expect(g.calls.filter((c) => c.op === 'getVersion')).toHaveLength(1);
  });

  it('pages through children with the continuation token and flags truncation at the bound', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', ok(issueBody()));
    const page = (n: number) => () =>
      ok({
        issues: Array.from({ length: 100 }, (_, i) => ({
          key: `PLAT-${String(n * 100 + i + 100)}`,
          fields: { duedate: null, fixVersions: [] },
        })),
        nextPageToken: `t${String(n + 1)}`,
        isLast: false,
      });
    for (let n = 0; n < 5; n += 1) g.searches.push(page(n));
    const fact = await readOne(g);
    expect(fact).toMatchObject({ openChildCount: 500, childrenTruncated: true });
    const tokens = g.calls
      .filter((c) => c.op === 'search')
      .map((c) => (c.detail as { nextPageToken?: string }).nextPageToken);
    expect(tokens).toEqual([undefined, 't1', 't2', 't3', 't4']);
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'PERMISSION_DENIED'],
    [401, 'PERMISSION_DENIED'],
    [500, 'FETCH_FAILED'],
  ])('HTTP %i becomes UNAVAILABLE %s, never a healthy fact', async (code, reason) => {
    const g = new FakeGateway();
    g.issues.set('10001', status(code));
    expect(await readOne(g)).toEqual({
      availability: 'UNAVAILABLE',
      issueId: '10001',
      issueKey: 'PLAT-12',
      role: 'PRIMARY',
      reason,
    });
  });

  it('retries throttling with the (capped) Retry-After, then succeeds', async () => {
    const g = new FakeGateway();
    let n = 0;
    g.issues.set('10001', () => (n++ < 2 ? status(429, 30) : ok(issueBody({ category: 'done' }))));
    const fact = await readOne(g);
    expect(fact.availability).toBe('OK');
    expect(sleeps).toEqual([5000, 5000]); // 30 s asked, 5 s cap
  });

  it('persistent throttling is RATE_LIMITED after bounded retries', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', status(429));
    const fact = await readOne(g);
    expect(fact).toMatchObject({ availability: 'UNAVAILABLE', reason: 'RATE_LIMITED' });
    expect(g.calls.filter((c) => c.op === 'getIssue')).toHaveLength(3);
  });

  it.each([
    [
      'a missing status category',
      ok({ id: '10001', key: 'PLAT-12', fields: { project: { key: 'P' } } }),
    ],
    ['a non-object body', ok('nope')],
    ['an unparseable due date', ok(issueBody({ duedate: '31/01/2027' }))],
    ['a non-string resolution date', ok(issueBody({ category: 'done', resolutiondate: 5 }))],
    ['a fix version without an id', ok(issueBody({ fixVersions: [{ name: 'x' }] }))],
  ])('%s is FETCH_FAILED, not a guess', async (_name, response) => {
    const g = new FakeGateway();
    g.issues.set('10001', response);
    expect(await readOne(g)).toMatchObject({ availability: 'UNAVAILABLE', reason: 'FETCH_FAILED' });
  });

  it('a failing version lookup or children search makes the issue unavailable (no silent "no children")', async () => {
    const a = new FakeGateway();
    a.issues.set('10001', ok(issueBody({ fixVersions: [{ id: '5' }] })));
    a.versions.set('5', status(500));
    expect(await readOne(a)).toMatchObject({ availability: 'UNAVAILABLE' });

    const b = new FakeGateway();
    b.issues.set('10001', ok(issueBody()));
    b.searches.push(() => status(500));
    expect(await readOne(b)).toMatchObject({ availability: 'UNAVAILABLE', reason: 'FETCH_FAILED' });
  });

  it('a transport exception is contained and logged without leaking details', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', () => {
      throw new Error('socket hang up for secret-token-123');
    });
    expect(await readOne(g)).toMatchObject({ availability: 'UNAVAILABLE', reason: 'FETCH_FAILED' });
    expect(JSON.stringify(logs)).not.toContain('secret-token-123');
  });

  it('one bad link does not hide the others, and order is preserved', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', status(404));
    g.issues.set('10002', ok(issueBody({ id: '10002', key: 'PLAT-2', category: 'done' })));
    const facts = (await build(g).read([
      link('10001', 'PLAT-1'),
      link('10002', 'PLAT-2'),
    ])) as Extract<DeliveryFacts, { outcome: 'AVAILABLE' }>;
    expect(facts.issues.map((i) => i.availability)).toEqual(['UNAVAILABLE', 'OK']);
  });

  it('uses the live key when the issue was moved or renamed', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', ok(issueBody({ key: 'NEW-9', category: 'done' })));
    expect(await readOne(g)).toMatchObject({ issueKey: 'NEW-9' });
  });

  it('refuses to embed a malformed key in JQL', async () => {
    const g = new FakeGateway();
    g.issues.set('10001', ok(issueBody({ key: 'PLAT-1" OR 1=1' })));
    expect(await readOne(g)).toMatchObject({ availability: 'UNAVAILABLE' });
    expect(g.calls.some((c) => c.op === 'search')).toBe(false);
  });

  it('no links is truthfully available-and-empty', async () => {
    const facts = await build(new FakeGateway()).read([]);
    expect(facts).toMatchObject({ outcome: 'AVAILABLE', issues: [], throughput: null });
  });
});

describe('evaluation on real adapter facts never reports a healthy status without evidence', () => {
  it('Jira forbidden/unreachable => UNKNOWN, never ON_TRACK', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const g = new FakeGateway();
    g.issues.set('10001', status(403));
    (world.deps as { facts: unknown }).facts = build(g);
    const preview = await previewEvaluation(world.deps, EDITOR, commitment.id);
    expect(preview.ok && preview.value.status).toBe('UNKNOWN');
  });

  it('a slipped release date read from Jira makes the promise AT_RISK or worse', async () => {
    const { world, commitment } = await activeLinkedCommitment();
    const g = new FakeGateway();
    g.issues.set('10001', ok(issueBody({ fixVersions: [{ id: '5' }] })));
    g.versions.set('5', ok(versionBody('5', '4.2', false, '2027-02-12'))); // due 2027-01-31
    (world.deps as { facts: unknown }).facts = build(g);
    const preview = await previewEvaluation(world.deps, EDITOR, commitment.id);
    expect(preview.ok && ['AT_RISK', 'BREACHED']).toContain(preview.ok && preview.value.status);
    expect(preview.ok && preview.value.forecastDate).toBe('2027-02-12');
  });
});
