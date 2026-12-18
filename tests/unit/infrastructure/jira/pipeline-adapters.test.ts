import { beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
vi.mock('@forge/events', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    Queue: class {
      constructor(readonly params: { key: string }) {
        queueKeys.push(params.key);
      }
      push = push;
    },
  };
});
const queueKeys: string[] = [];

const depsHolder: { current: unknown } = { current: null };
vi.mock('../../../../src/functions/deps', () => ({
  createDeps: () => Promise.resolve(depsHolder.current),
}));

import { InvocationError } from '@forge/events';

import { processQueueMessage } from '../../../../src/application/event-pipeline';
import { handler as consume } from '../../../../src/functions/consumers/recompute-consumer';
import * as triggers from '../../../../src/functions/triggers/jira-events';
import {
  createForgeRecomputeQueue,
  RECOMPUTE_QUEUE,
} from '../../../../src/infrastructure/forge-queue';
import { createJiraEventResolver } from '../../../../src/infrastructure/jira/jira-event-resolver';
import {
  SqlAcceptanceRepository,
  SqlAuditRepository,
  SqlEvaluationRepository,
  SqlEventInbox,
  SqlLinkRepository,
  SqlNotificationLedger,
  SqlPropertySyncQueue,
  SqlSettingsRepository,
} from '../../../../src/infrastructure/forge-sql/ledger-repositories';
import { SqlCommitmentRepository } from '../../../../src/infrastructure/forge-sql/commitment-repository';
import { FakeGateway, ok, status } from '../../../helpers/fake-jira-gateway';
import { issueUpdatedPayload, release, seedPipeline } from '../../../helpers/pipeline';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const sleep = () => Promise.resolve();

beforeEach(() => {
  push.mockReset().mockResolvedValue({ jobId: 'j' });
  queueKeys.length = 0;
});

describe('Forge queue producer (@forge/events 3.x)', () => {
  it('pushes small versioned identifier-only messages with concurrency keys', async () => {
    const q = createForgeRecomputeQueue();
    await q.enqueueEvent('a'.repeat(64));
    await q.enqueue('11111111-1111-4111-8111-111111111111', 'link_added');
    expect(queueKeys).toEqual([RECOMPUTE_QUEUE]);
    expect(push.mock.calls[0]?.[0]).toEqual({
      body: { v: 1, kind: 'EVENT', fingerprint: 'a'.repeat(64) },
      concurrency: { key: 'jira-events', limit: 4 },
    });
    expect(push.mock.calls[1]?.[0]).toEqual({
      body: {
        v: 1,
        kind: 'COMMITMENT',
        commitmentId: '11111111-1111-4111-8111-111111111111',
        reason: 'link_added',
      },
      concurrency: { key: 'commitment-11111111-1111-4111-8111-111111111111', limit: 1 },
    });
    expect(JSON.stringify(push.mock.calls)).not.toMatch(/arr|customer|title/i);
  });

  it.each([
    'RateLimitError',
    'PartialSuccessError',
    'PayloadTooBigError',
    'InvocationLimitReachedError',
    'InternalServerError',
  ])('a %s from the platform is never swallowed', async (name) => {
    push.mockRejectedValue(Object.assign(new Error('x'), { name }));
    await expect(createForgeRecomputeQueue().enqueueEvent('a'.repeat(64))).rejects.toMatchObject({
      name,
    });
  });

  it('the queue name satisfies the platform limit (36 chars, [a-zA-Z0-9-_])', () => {
    expect(RECOMPUTE_QUEUE).toMatch(/^[a-zA-Z0-9-_]{1,36}$/);
  });
});

describe('trigger handlers', () => {
  it('store and queue a relevant event; ignore an irrelevant one; never call Jira', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    const reads = s.jira.reads;
    await triggers.issueUpdated(issueUpdatedPayload('10001', ['fixVersions']));
    await triggers.issueUpdated(issueUpdatedPayload('10001', ['summary'], { changelogId: '9' }));
    expect(s.world.eventQueue).toHaveLength(1);
    expect(s.world.inbox.size).toBe(1);
    expect(s.jira.reads).toBe(reads);
  });

  it('every subscribed event has its own handler wired to its own event name', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    await triggers.issueDeleted({ issue: { id: '10001' }, timestamp: '1797070800000' });
    for (const [fn, id] of [
      [triggers.versionUpdated, '1'],
      [triggers.versionReleased, '2'],
      [triggers.versionUnreleased, '3'],
      [triggers.versionDeleted, '4'],
      [triggers.versionMerged, '5'],
    ] as const) {
      await fn({ version: { id }, timestamp: '1797070800000' });
    }
    expect([...s.world.inbox.values()].map((r) => r.eventType).sort()).toEqual([
      'avi:jira:deleted:issue',
      'avi:jira:deleted:version',
      'avi:jira:merged:version',
      'avi:jira:released:version',
      'avi:jira:unreleased:version',
      'avi:jira:updated:version',
    ]);
  });

  it('a queue refusal keeps the stored event and fails the invocation loudly', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    s.world.behaviour.enqueueEventFails = true;
    await expect(triggers.issueUpdated(issueUpdatedPayload('10001', ['duedate']))).rejects.toThrow(
      /stored but could not be queued/,
    );
    expect([...s.world.inbox.values()][0]?.state).toBe('PENDING');
  });

  it('malformed payloads are dropped without throwing (nothing to retry)', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    await expect(triggers.issueUpdated(null)).resolves.toBeUndefined();
    await expect(triggers.versionReleased({ version: {} })).resolves.toBeUndefined();
    expect(s.world.inbox.size).toBe(0);
  });
});

describe('consumer handler (Forge async-events contract)', () => {
  it('returns normally for DONE, DUPLICATE and PERMANENT', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    await triggers.issueUpdated(issueUpdatedPayload('10001', ['fixVersions']));
    const fingerprint = [...s.world.inbox.keys()][0];
    const body = { v: 1, kind: 'EVENT', fingerprint };
    expect(await consume({ body })).toBeUndefined();
    expect(await consume({ body })).toBeUndefined(); // duplicate delivery
    expect(await consume({ body: { v: 9 } })).toBeUndefined(); // permanent: no retry loop
  });

  it('returns an InvocationError with a bounded delay for a transient failure', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    s.world.resolver.parents.set('10050', 'ERR:RATE_LIMITED');
    await triggers.issueUpdated({
      ...issueUpdatedPayload('10050', ['duedate']),
      issue: { id: '10050', key: 'PLAT-50' },
    });
    const fingerprint = [...s.world.inbox.keys()][0];
    const out = await consume({
      body: { v: 1, kind: 'EVENT', fingerprint },
      retryContext: { retryCount: 0 },
    });
    // the SDK's constructor returns the plain serialisable form: { _retry, retryOptions }
    expect(out).toMatchObject({ _retry: true });
    expect(out).toEqual(new InvocationError(out?.retryOptions));
    expect(out?.retryOptions.retryAfter).toBeGreaterThan(0);
    expect(out?.retryOptions.retryAfter).toBeLessThanOrEqual(900);
    expect(out?.retryOptions.retryReason).toBe('FUNCTION_UPSTREAM_RATE_LIMITED'); // Jira throttled us
  });

  it('uses the plain retry reason for a non-throttling transient failure (database)', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    await triggers.issueUpdated(issueUpdatedPayload('10001', ['fixVersions']));
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    s.world.behaviour.evaluationAppendFails = true;
    const fingerprint = [...s.world.inbox.keys()][0];
    const out = await consume({ body: { v: 1, kind: 'EVENT', fingerprint } });
    expect(out?.retryOptions.retryReason).toBe('FUNCTION_RETRY_REQUEST');
  });

  it('uses the upstream-rate-limit reason when Jira throttled us', async () => {
    const s = await seedPipeline();
    depsHolder.current = s.world.deps;
    s.world.resolver.versions.set('20001', 'ERR:RATE_LIMITED');
    await triggers.versionUpdated({ version: { id: '20001' }, timestamp: '1797070800000' });
    const fingerprint = [...s.world.inbox.keys()][0];
    const out = await consume({ body: { v: 1, kind: 'EVENT', fingerprint } });
    expect(out?.retryOptions.retryReason).toBe('FUNCTION_UPSTREAM_RATE_LIMITED');
  });
});

describe('Jira event resolver', () => {
  const resolver = (g: FakeGateway) => createJiraEventResolver({ gateway: g, sleep, logger });

  it('finds the parent of an issue, or none', async () => {
    const g = new FakeGateway();
    g.issues.set('10050', ok({ fields: { parent: { id: '10001' } } }));
    g.issues.set('10051', ok({ fields: { parent: null } }));
    g.issues.set('10052', ok({ fields: {} }));
    expect(await resolver(g).parentOf('10050')).toEqual({ ok: true, parentId: '10001' });
    expect(await resolver(g).parentOf('10051')).toEqual({ ok: true, parentId: null });
    expect(await resolver(g).parentOf('10052')).toEqual({ ok: true, parentId: null });
    expect(g.calls.every((c) => c.actor === 'app')).toBe(true);
  });

  it('a parentless issue has no fields object at all: that is "no parent", not a failed lookup (seen live)', async () => {
    // Real Jira omits "fields" when the only requested field is empty: { expand, id, self, key }.
    const g = new FakeGateway();
    g.issues.set(
      '10053',
      ok({
        expand: 'renderedFields',
        id: '10053',
        self: 'https://x/rest/api/3/issue/10053',
        key: 'P-1',
      }),
    );
    expect(await resolver(g).parentOf('10053')).toEqual({ ok: true, parentId: null });
  });

  it('a 2xx body that is not an object is still a failed lookup', async () => {
    const g = new FakeGateway();
    g.issues.set('10054', ok(null));
    g.issues.set('10055', ok('not json'));
    g.issues.set('10056', ok([]));
    for (const id of ['10054', '10055', '10056']) {
      expect(await resolver(g).parentOf(id)).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    }
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'PERMISSION_DENIED'],
    [429, 'RATE_LIMITED'],
    [500, 'FETCH_FAILED'],
  ])('parent lookup HTTP %i -> %s', async (code, reason) => {
    const g = new FakeGateway();
    g.issues.set('10050', status(code));
    expect(await resolver(g).parentOf('10050')).toEqual({ ok: false, reason });
  });

  it('rejects ids that are not plain numbers before any request (no query injection)', async () => {
    const g = new FakeGateway();
    expect(await resolver(g).parentOf('1 OR 1=1')).toEqual({ ok: false, reason: 'FETCH_FAILED' });
    expect(await resolver(g).issuesWithVersion('20001 OR project = X')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    expect(g.calls).toHaveLength(0);
  });

  it('lists issues with a version, adds their parents, pages by token and flags truncation', async () => {
    const g = new FakeGateway();
    g.searches.push(() =>
      ok({
        issues: [
          { id: '1', fields: { parent: { id: '9' } } },
          { id: '2', fields: {} },
        ],
        nextPageToken: 't',
        isLast: false,
      }),
    );
    g.searches.push(() => ok({ issues: [{ id: '3', fields: {} }], isLast: true }));
    const r = await resolver(g).issuesWithVersion('20001');
    expect(r).toMatchObject({ ok: true, truncated: false });
    expect(r.ok && [...r.issueIds].sort()).toEqual(['1', '2', '3', '9']);
    expect(g.calls.map((c) => c.arg)).toEqual(['fixVersion = 20001', 'fixVersion = 20001']);

    const h = new FakeGateway();
    for (let i = 0; i < 5; i += 1)
      h.searches.push(() =>
        ok({
          issues: [{ id: String(i + 1), fields: {} }],
          nextPageToken: `t${String(i)}`,
          isLast: false,
        }),
      );
    expect(await resolver(h).issuesWithVersion('20001')).toMatchObject({
      ok: true,
      truncated: true,
    });
  });

  it('a failing or malformed search is reported, not guessed', async () => {
    const g = new FakeGateway();
    g.searches.push(() => status(404));
    expect(await resolver(g).issuesWithVersion('20001')).toEqual({
      ok: false,
      reason: 'NOT_FOUND',
    });
    g.searches.push(() => ok({ notIssues: true }));
    expect(await resolver(g).issuesWithVersion('20001')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
    g.searches.push(() => ok({ issues: [{ nope: 1 }] }));
    expect(await resolver(g).issuesWithVersion('20001')).toEqual({
      ok: false,
      reason: 'FETCH_FAILED',
    });
  });
});

describe('the whole pipeline on the SQL repositories (SQLite harness, not TiDB)', () => {
  it('event -> inbox -> worker -> transition -> audit -> notification, once, with replay safety', async () => {
    const h = createSqliteHarness();
    const s = await seedPipeline((w) => {
      Object.assign(w.deps, {
        commitments: new SqlCommitmentRepository(h.executor),
        links: new SqlLinkRepository(h.executor),
        evaluations: new SqlEvaluationRepository(h.executor),
        audit: new SqlAuditRepository(h.executor),
        notifications: new SqlNotificationLedger(h.executor),
        acceptances: new SqlAcceptanceRepository(h.executor),
        settings: new SqlSettingsRepository(h.executor),
        inbox: new SqlEventInbox(h.executor),
        propertySync: new SqlPropertySyncQueue(h.executor),
      });
    });
    s.world.clock.set('2026-12-12', '12:01:30');
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');

    depsHolder.current = s.world.deps;
    const payload = issueUpdatedPayload('10001', ['fixVersions']);
    await triggers.issueUpdated(payload);
    await triggers.issueUpdated(structuredClone(payload)); // duplicate trigger delivery
    expect(h.raw('SELECT COUNT(*) AS n FROM event_inbox')[0]).toEqual({ n: 1 });
    const fingerprint = h.raw('SELECT fingerprint FROM event_inbox')[0]?.['fingerprint'];

    const out = await processQueueMessage(s.world.deps, { v: 1, kind: 'EVENT', fingerprint });
    expect(out).toMatchObject({ kind: 'DONE', recomputed: 2 });
    expect(await processQueueMessage(s.world.deps, { v: 1, kind: 'EVENT', fingerprint })).toEqual({
      kind: 'DUPLICATE',
    });

    expect(h.raw('SELECT risk_status FROM commitment ORDER BY due_date')[0]).toEqual({
      risk_status: 'AT_RISK',
    });
    expect(
      h.raw(
        "SELECT COUNT(*) AS n FROM audit_event WHERE type = 'RISK_STATUS_CHANGED' AND after_json LIKE '%AT_RISK%'",
      )[0],
    ).toEqual({ n: 1 });
    expect(h.raw('SELECT delivery_state, comment_id FROM notification_dedupe')).toEqual([
      { delivery_state: 'SENT', comment_id: 'c-1' },
    ]);
    expect(s.world.sentNotifications).toHaveLength(1);
    expect(h.raw('SELECT state FROM event_inbox')[0]).toEqual({ state: 'COMPLETED' });
    expect(h.raw('SELECT COUNT(*) AS n FROM issue_property_sync')[0]).toEqual({ n: 0 });
    expect(
      h.raw('SELECT COUNT(*) AS n FROM commitment WHERE pending_audit IS NOT NULL')[0],
    ).toEqual({ n: 0 });
  });
});
