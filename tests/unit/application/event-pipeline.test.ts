import { describe, expect, it } from 'vitest';

import {
  ingestJiraEvent,
  MAX_ATTEMPTS,
  processQueueMessage,
  repairInbox,
} from '../../../src/application/event-pipeline';
import { repairIssueProperties } from '../../../src/application/issue-property-sync';
import { recomputeCommitment } from '../../../src/application/recompute';
import { dailySweep } from '../../../src/application/sweep';
import { instant } from '../../helpers/builders';
import { issueUpdatedPayload, OWNER_ACME, release, seedPipeline } from '../../helpers/pipeline';

type Seeded = Awaited<ReturnType<typeof seedPipeline>>;

const msg = (fingerprint: string) => ({ v: 1, kind: 'EVENT', fingerprint });
const T1 = 1_797_070_800_000;

/** Baseline: evaluate everything once (all ON_TRACK); the clock then sits 90 s after 12:00. */
async function baselined(): Promise<Seeded> {
  const s = await seedPipeline();
  for (const id of [s.c101, s.c104, s.c102]) {
    await recomputeCommitment(s.world.deps, {
      commitmentId: id,
      trigger: 'test',
      correlationId: 'base',
    });
  }
  s.world.sentNotifications.length = 0;
  s.world.clock.set('2026-12-12', '12:01:30');
  return s;
}

async function deliver(s: Seeded, payload: unknown) {
  const r = await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', payload);
  if (r.kind !== 'QUEUED') throw new Error(`expected QUEUED, got ${r.kind}`);
  return r.fingerprint;
}

async function deliverVersion(
  s: Seeded,
  name:
    | 'avi:jira:updated:version'
    | 'avi:jira:released:version'
    | 'avi:jira:unreleased:version'
    | 'avi:jira:deleted:version'
    | 'avi:jira:merged:version',
  extra: Record<string, unknown> = {},
) {
  const r = await ingestJiraEvent(s.world.deps, name, {
    version: { id: '20001' },
    timestamp: '1797070800000',
    ...extra,
  });
  if (r.kind !== 'QUEUED') throw new Error(`expected QUEUED, got ${r.kind}`);
  return r.fingerprint;
}

/** Transitions INTO AT_RISK (the baseline's UNKNOWN -> ON_TRACK audit is not counted). */
const riskAudits = (s: Seeded, id: string) =>
  s.world.audit.filter(
    (a) =>
      a.type === 'RISK_STATUS_CHANGED' &&
      a.commitmentId === id &&
      (a.afterJson ?? '').includes('"AT_RISK"'),
  );

describe('ingest: validate, deduplicate, store, queue', () => {
  it('a relevant update is stored, queued once and marked QUEUED', async () => {
    const s = await baselined();
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    expect(s.world.eventQueue).toEqual([fp]);
    expect(s.world.inbox.get(fp)).toMatchObject({
      state: 'QUEUED',
      eventType: 'avi:jira:updated:issue',
    });
    // only identifiers and field names are stored
    expect(JSON.stringify([...s.world.inbox.values()])).not.toMatch(/24000000|Acme/);
  });

  it('irrelevant and invalid events never reach the inbox or the queue', async () => {
    const s = await baselined();
    const ignored = await ingestJiraEvent(
      s.world.deps,
      'avi:jira:updated:issue',
      issueUpdatedPayload('10001', ['summary']),
    );
    expect(ignored.kind).toBe('IGNORED');
    expect(
      (await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', { issue: {} })).kind,
    ).toBe('INVALID');
    expect((await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', null)).kind).toBe(
      'INVALID',
    );
    expect(s.world.inbox.size).toBe(0);
    expect(s.world.eventQueue).toEqual([]);
  });

  it('duplicate delivery of the same event is dropped (one queue message)', async () => {
    const s = await baselined();
    const p = issueUpdatedPayload('10001', ['fixVersions']);
    await deliver(s, p);
    const again = await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', structuredClone(p));
    expect(again.kind).toBe('DUPLICATE');
    expect(s.world.eventQueue).toHaveLength(1);
    expect(s.world.inbox.size).toBe(1);
  });

  it('a later, different event on the same issue is not dropped as a duplicate', async () => {
    const s = await baselined();
    await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '1', timestamp: T1 }),
    );
    await deliver(
      s,
      issueUpdatedPayload('10001', ['duedate'], { changelogId: '2', timestamp: T1 + 60_000 }),
    );
    expect(s.world.inbox.size).toBe(2);
    expect(s.world.eventQueue).toHaveLength(2);
  });

  it('a queue failure keeps the stored event and reports it; a redelivery queues it', async () => {
    const s = await baselined();
    s.world.behaviour.enqueueEventFails = true;
    const p = issueUpdatedPayload('10001', ['fixVersions']);
    const r = await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', p);
    expect(r.kind).toBe('QUEUE_FAILED');
    expect([...s.world.inbox.values()][0]?.state).toBe('PENDING');
    expect(s.world.logs.some((l) => l.event === 'event.enqueue_failed')).toBe(true);

    s.world.behaviour.enqueueEventFails = false;
    const again = await ingestJiraEvent(s.world.deps, 'avi:jira:updated:issue', p);
    expect(again.kind).toBe('QUEUED');
    expect(s.world.eventQueue).toHaveLength(1);
  });

  it('the daily repair re-queues a stranded event', async () => {
    const s = await baselined();
    s.world.behaviour.enqueueEventFails = true;
    await ingestJiraEvent(
      s.world.deps,
      'avi:jira:updated:issue',
      issueUpdatedPayload('10001', ['fixVersions']),
    );
    s.world.behaviour.enqueueEventFails = false;
    s.world.clock.set('2026-12-12', '13:00:00');
    expect((await repairInbox(s.world.deps)).requeued).toBe(1);
    expect(s.world.eventQueue).toHaveLength(1);
    expect([...s.world.inbox.values()][0]?.state).toBe('QUEUED');
    expect((await repairInbox(s.world.deps)).requeued).toBe(0);
  });

  it('the repair purges finished events past retention and keeps recent ones', async () => {
    const s = await baselined();
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    await processQueueMessage(s.world.deps, msg(fp));
    expect((await repairInbox(s.world.deps)).purged).toBe(0);
    s.world.clock.set('2027-01-30', '12:00:00');
    expect((await repairInbox(s.world.deps)).purged).toBe(1);
    expect(s.world.inbox.size).toBe(0);
  });
});

describe('worker: shared epic, fresh facts, one engine', () => {
  it('a release slip makes only the affected promise At risk and notifies only its owner, once', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));

    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 2,
    });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
    expect(s.world.commitments.get(s.c104)?.riskStatus).toBe('ON_TRACK');
    expect(s.world.commitments.get(s.c102)?.riskStatus).toBe('WATCH'); // 5 days of slack < 7-day margin, untouched
    expect(s.world.sentNotifications).toHaveLength(1);
    expect(s.world.sentNotifications[0]).toMatchObject({
      ownerAccountId: OWNER_ACME,
      kind: 'WORSENED',
      fromStatus: 'ON_TRACK',
      toStatus: 'AT_RISK',
      customerName: 'Acme Health',
      issueKey: 'PLAT-12',
    });
    expect(riskAudits(s, s.c101)).toHaveLength(1);
    expect(s.world.inbox.get(fp)?.state).toBe('COMPLETED');
    expect(s.world.properties.get('10001')).toMatchObject({
      activeCount: 2,
      worstStatus: 'AT_RISK',
    });
    expect(s.world.propertyDirty.size).toBe(0);
  });

  it('replaying the same message sends nothing and changes nothing', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    await processQueueMessage(s.world.deps, msg(fp));
    const audits = s.world.audit.length;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toEqual({ kind: 'DUPLICATE' });
    expect(await processQueueMessage(s.world.deps, msg(fp))).toEqual({ kind: 'DUPLICATE' });
    expect(s.world.sentNotifications).toHaveLength(1);
    expect(s.world.audit).toHaveLength(audits);
  });

  it('a different event for the same unchanged transition does not notify again', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const a = await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '1', timestamp: T1 }),
    );
    const b = await deliver(
      s,
      issueUpdatedPayload('10001', ['duedate'], { changelogId: '2', timestamp: T1 + 99_000 }),
    );
    await processQueueMessage(s.world.deps, msg(a));
    await processQueueMessage(s.world.deps, msg(b));
    expect(s.world.sentNotifications).toHaveLength(1);
    expect(riskAudits(s, s.c101)).toHaveLength(1);
  });

  it('two workers on one event: one does the work, the other backs off; still one notification', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    const [a, b] = await Promise.all([
      processQueueMessage(s.world.deps, msg(fp)),
      processQueueMessage(s.world.deps, msg(fp)),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(['DONE', 'RETRY']);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('two different events racing on one epic: one transition, one notification', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const a = await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '1', timestamp: T1 }),
    );
    const b = await deliver(
      s,
      issueUpdatedPayload('10001', ['duedate'], { changelogId: '2', timestamp: T1 + 99_000 }),
    );
    const results = await Promise.all([
      processQueueMessage(s.world.deps, msg(a)),
      processQueueMessage(s.world.deps, msg(b)),
    ]);
    for (const r of results) expect(['DONE', 'RETRY']).toContain(r.kind);
    for (const fp of [a, b]) await processQueueMessage(s.world.deps, msg(fp));
    expect(s.world.sentNotifications).toHaveLength(1);
    expect(riskAudits(s, s.c101)).toHaveLength(1);
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
  });

  it('out-of-order delivery converges on the latest Jira state', async () => {
    const s = await baselined();
    const first = await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '1', timestamp: T1 }),
    );
    const second = await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '2', timestamp: T1 + 99_000 }),
    );
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    await processQueueMessage(s.world.deps, msg(second));
    await processQueueMessage(s.world.deps, msg(first));
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
    expect(riskAudits(s, s.c101)).toHaveLength(1);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('a recovery after a slip is a new transition, announced as RECOVERED', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    await processQueueMessage(
      s.world.deps,
      msg(
        await deliver(
          s,
          issueUpdatedPayload('10001', ['fixVersions'], { changelogId: '1', timestamp: T1 }),
        ),
      ),
    );
    s.world.clock.set('2026-12-12', '14:00:00');
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-01-10');
    await processQueueMessage(
      s.world.deps,
      msg(
        await deliver(
          s,
          issueUpdatedPayload('10001', ['fixVersions'], {
            changelogId: '2',
            timestamp: T1 + 7_200_000,
          }),
        ),
      ),
    );
    expect(s.world.sentNotifications.map((n) => n.kind)).toEqual(['WORSENED', 'RECOVERED']);
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('ON_TRACK');
  });

  it('a child issue change recomputes the epic’s commitments through the parent', async () => {
    const s = await baselined();
    s.world.resolver.parents.set('10050', '10001');
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, {
      ...issueUpdatedPayload('10050', ['duedate']),
      issue: { id: '10050', key: 'PLAT-50' },
    });
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 2,
    });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
  });

  it('an event for an issue nothing depends on completes with no work', async () => {
    const s = await baselined();
    const reads = s.jira.reads;
    const fp = await deliver(s, issueUpdatedPayload('99999', ['status']));
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 0,
    });
    expect(s.jira.reads).toBe(reads);
  });

  it('a deleted issue uses the persisted links and lands on UNKNOWN, never healthy', async () => {
    const s = await baselined();
    delete s.jira.issues['PLAT-20'];
    const r = await ingestJiraEvent(s.world.deps, 'avi:jira:deleted:issue', {
      issue: { id: '10020' },
      timestamp: '1797070800000',
    });
    if (r.kind !== 'QUEUED') throw new Error(r.kind);
    expect(await processQueueMessage(s.world.deps, msg(r.fingerprint))).toMatchObject({
      kind: 'DONE',
      recomputed: 1,
    });
    expect(s.world.commitments.get(s.c102)?.riskStatus).toBe('UNKNOWN');
  });
});

describe('worker: version events', () => {
  it('maps the version to its issues and recomputes their commitments', async () => {
    const s = await baselined();
    s.world.resolver.versions.set('20001', ['10001']);
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliverVersion(s, 'avi:jira:updated:version');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 2,
    });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
  });

  it.each(['avi:jira:released:version', 'avi:jira:unreleased:version'] as const)(
    '%s is handled',
    async (name) => {
      const s = await baselined();
      s.world.resolver.versions.set('20001', ['10020']);
      const fp = await deliverVersion(s, name);
      expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
        kind: 'DONE',
        recomputed: 1,
      });
    },
  );

  it('a deleted version that cannot be mapped re-evaluates everything open (nothing missed)', async () => {
    const s = await baselined();
    s.world.resolver.versions.set('20001', 'ERR:NOT_FOUND');
    const fp = await deliverVersion(s, 'avi:jira:deleted:version');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 3,
    });
  });

  it('too many issues on the version (truncated) also falls back to everything open', async () => {
    const s = await baselined();
    s.world.resolver.versions.set('20001', ['10001']);
    s.world.resolver.versionsTruncated = true;
    const fp = await deliverVersion(s, 'avi:jira:released:version');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ recomputed: 3 });
  });

  it('Jira throttling while mapping a version is a transient retry', async () => {
    const s = await baselined();
    s.world.resolver.versions.set('20001', 'ERR:RATE_LIMITED');
    const fp = await deliverVersion(s, 'avi:jira:updated:version');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'RETRY',
      reason: 'VERSION_RATE_LIMITED',
    });
  });

  it('a merge maps via the surviving version', async () => {
    const s = await baselined();
    s.world.resolver.versions.set('20001', ['10001']);
    const fp = await deliverVersion(s, 'avi:jira:merged:version', {
      mergedVersion: { id: '20002' },
    });
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'DONE',
      recomputed: 2,
    });
  });
});

describe('worker: failures are classified, retried with state, and bounded', () => {
  it('Jira throttling while mapping the parent is a transient RETRY; a later attempt completes', async () => {
    const s = await baselined();
    s.world.resolver.parents.set('10050', 'ERR:RATE_LIMITED');
    const fp = await deliver(s, {
      ...issueUpdatedPayload('10050', ['duedate']),
      issue: { id: '10050', key: 'PLAT-50' },
    });
    const first = await processQueueMessage(s.world.deps, msg(fp));
    expect(first).toMatchObject({ kind: 'RETRY', reason: 'PARENT_RATE_LIMITED' });
    expect(first.kind === 'RETRY' && first.retryAfterSeconds).toBeGreaterThanOrEqual(5);
    expect(s.world.inbox.get(fp)).toMatchObject({
      state: 'RETRY_PENDING',
      lastError: 'PARENT_RATE_LIMITED',
      attempts: 1,
    });

    s.world.resolver.parents.set('10050', '10001');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'DONE' });
    expect(s.world.inbox.get(fp)).toMatchObject({
      state: 'COMPLETED',
      lastError: null,
      attempts: 2,
    });
  });

  it('a Jira outage during evaluation yields UNKNOWN (not healthy) and no noisy notification', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = 'THROW';
    const fp = await deliver(s, issueUpdatedPayload('10001', ['status']));
    expect((await processQueueMessage(s.world.deps, msg(fp))).kind).toBe('DONE');
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('UNKNOWN');
    expect(s.world.commitments.get(s.c104)?.riskStatus).toBe('UNKNOWN');
    expect(s.world.sentNotifications).toHaveLength(0);
    expect(JSON.stringify(s.world.logs)).not.toContain('secret-detail-777');
  });

  it('a database failure mid-recompute is retried; when it clears the transition happens once', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    s.world.behaviour.evaluationAppendFails = true;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'RETRY',
      reason: 'RECOMPUTE_INCOMPLETE',
    });
    expect(s.world.inbox.get(fp)?.state).toBe('RETRY_PENDING');
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('ON_TRACK');

    s.world.behaviour.evaluationAppendFails = false;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'DONE' });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
    expect(riskAudits(s, s.c101)).toHaveLength(1);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('gives up after the attempt limit: FAILED_PERMANENT, recorded, not retried forever', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    s.world.behaviour.evaluationAppendFails = true;
    let last;
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
      s.world.clock.set('2026-12-12', `${String(13 + i).padStart(2, '0')}:00:00`);
      last = await processQueueMessage(s.world.deps, msg(fp));
      if (last.kind === 'PERMANENT') break;
    }
    expect(last).toMatchObject({ kind: 'PERMANENT' });
    expect(s.world.inbox.get(fp)).toMatchObject({
      state: 'FAILED_PERMANENT',
      attempts: MAX_ATTEMPTS,
    });
    expect(s.world.inbox.get(fp)?.lastError).toContain('EXHAUSTED');
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'PERMANENT' });
    expect(s.world.logs.some((l) => l.event === 'worker.failed_permanently')).toBe(true);
  });

  it.each([
    ['not an object', 'x'],
    ['wrong version', { v: 2, kind: 'EVENT', fingerprint: 'a'.repeat(64) }],
    ['unknown kind', { v: 1, kind: 'WIPE', fingerprint: 'a'.repeat(64) }],
    ['bad fingerprint', { v: 1, kind: 'EVENT', fingerprint: 'nope' }],
    ['bad commitment id', { v: 1, kind: 'COMMITMENT', commitmentId: '../../x', reason: 'r' }],
  ])('an invalid queue message (%s) is PERMANENT and touches nothing', async (_n, raw) => {
    const s = await baselined();
    const before = s.world.audit.length;
    expect(await processQueueMessage(s.world.deps, raw)).toEqual({
      kind: 'PERMANENT',
      reason: 'INVALID_MESSAGE',
    });
    expect(s.world.audit).toHaveLength(before);
  });

  it('an unknown fingerprint and a corrupted stored payload are permanent', async () => {
    const s = await baselined();
    expect(await processQueueMessage(s.world.deps, msg('b'.repeat(64)))).toMatchObject({
      kind: 'PERMANENT',
      reason: 'UNKNOWN_EVENT',
    });
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    const row = s.world.inbox.get(fp);
    if (row !== undefined) s.world.inbox.set(fp, { ...row, payload: '{"v":1,"kind":"x"}' });
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({
      kind: 'PERMANENT',
      reason: 'CORRUPT_EVENT',
    });
    expect(s.world.inbox.get(fp)?.state).toBe('FAILED_PERMANENT');
  });

  it('a COMMITMENT message recomputes just that commitment', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const out = await processQueueMessage(s.world.deps, {
      v: 1,
      kind: 'COMMITMENT',
      commitmentId: s.c101,
      reason: 'link_added',
    });
    expect(out).toMatchObject({ kind: 'DONE', recomputed: 1 });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
    expect(s.world.commitments.get(s.c104)?.riskStatus).toBe('ON_TRACK');
  });
});

describe('recovery: interrupted audit, property and notification work is finished by the sweep', () => {
  it('interrupted audit write: nothing is committed half-way, the retry writes it once', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    s.world.behaviour.auditAppendFails = true;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'RETRY' });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('ON_TRACK');
    expect(s.world.sentNotifications).toHaveLength(0); // nothing announced before the record exists
    s.world.behaviour.auditAppendFails = false;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'DONE' });
    expect(riskAudits(s, s.c101)).toHaveLength(1);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('interrupted outbox settlement (ADR 0006) is still repaired by the sweep', async () => {
    const s = await baselined();
    // a ledger change whose audit copy was interrupted leaves the event in the commitment's slot
    s.world.behaviour.settleFails = true;
    const { updateCommitment } = await import('../../../src/application/ledger-service');
    const current = s.world.commitments.get(s.c101);
    await updateCommitment(
      s.world.deps,
      { accountId: 'acct-editor-1' },
      s.c101,
      current?.rowVersion ?? 0,
      {
        consequence: 'changed',
      },
    );
    s.world.behaviour.settleFails = false;
    expect(s.world.pendingAudit.size).toBe(1);
    expect((await dailySweep(s.world.deps, 'sweep-a')).auditsSettled).toBe(1);
    await dailySweep(s.world.deps, 'sweep-b');
    expect(s.world.pendingAudit.size).toBe(0);
  });

  it('property sync failure never rolls back the transition; the dirty mark survives and the repair fixes it', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    s.world.behaviour.propertyWriteFails = true;
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'DONE' });
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK');
    expect(s.world.propertyDirty.get('10001')?.lastError).toBe('WRITE_FAILED');
    expect(s.world.properties.get('10001')?.worstStatus).not.toBe('AT_RISK');

    s.world.behaviour.propertyWriteFails = false;
    expect(await repairIssueProperties(s.world.deps)).toEqual({ repaired: 1, stillFailing: 0 });
    expect(s.world.properties.get('10001')).toMatchObject({ worstStatus: 'AT_RISK' });
    expect(s.world.propertyDirty.size).toBe(0);
    expect(await repairIssueProperties(s.world.deps)).toEqual({ repaired: 0, stillFailing: 0 });
  });

  it('interrupted notification: a sweep run twice delivers once and is otherwise a no-op', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    s.world.behaviour.notifierFails = true;
    await processQueueMessage(s.world.deps, msg(fp));
    s.world.behaviour.notifierFails = false;
    s.world.clock.set('2026-12-12', '13:00:00');
    const one = await dailySweep(s.world.deps, 's1');
    const two = await dailySweep(s.world.deps, 's2');
    expect(one.notificationsDelivered).toBe(1);
    expect(two.notificationsDelivered).toBe(0);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('a stuck PROCESSING worker: the sweep re-queues and the redelivery finishes the work', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    const fp = await deliver(s, issueUpdatedPayload('10001', ['fixVersions']));
    const row = s.world.inbox.get(fp);
    if (row !== undefined) {
      s.world.inbox.set(fp, {
        ...row,
        state: 'PROCESSING',
        updatedAt: instant('2026-12-12T12:00:00.000Z'),
      });
    }
    s.world.clock.set('2026-12-12', '13:00:00');
    expect((await dailySweep(s.world.deps, 's3')).eventsRequeued).toBe(1);
    expect(await processQueueMessage(s.world.deps, msg(fp))).toMatchObject({ kind: 'DONE' });
  });
});

describe('latency is measured per stage from the injected clock (local measurement, not live)', () => {
  it('splits trigger ingress, queue wait, worker time and end-to-end', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', '2027-02-12');
    // Jira stamps the event at 12:00:00; it reaches the trigger at 12:01:30 (the fake clock)
    const fp = await deliver(
      s,
      issueUpdatedPayload('10001', ['fixVersions'], {
        timestamp: Date.parse('2026-12-12T12:00:00.000Z'),
      }),
    );
    s.world.clock.set('2026-12-12', '12:02:00'); // the worker starts 30 s after the push
    s.jira.latencyMs = 250; // every Jira read costs 250 ms
    const out = await processQueueMessage(s.world.deps, msg(fp));
    if (out.kind !== 'DONE') throw new Error(out.kind);
    expect(out.timings.triggerIngressMs).toBe(90_000);
    expect(out.timings.queueWaitMs).toBe(30_000);
    expect(out.timings.workerMs).toBeGreaterThanOrEqual(250);
    expect(out.timings.endToEndMs).toBe(120_000 + out.timings.workerMs);
    expect(s.world.logs.find((l) => l.event === 'worker.completed')?.fields).toMatchObject({
      triggerIngressMs: 90_000,
      queueWaitMs: 30_000,
    });
  });
});
