import { describe, expect, it } from 'vitest';

import {
  buildNotification,
  CLAIM,
  notificationMarker,
  parseNotification,
  repairNotifications,
} from '../../../src/application/notifications';
import { recomputeCommitment } from '../../../src/application/recompute';
import { ERASED_ACCOUNT_ID } from '../../../src/domain/privacy/personal-data';
import { createJiraOwnerNotifier } from '../../../src/infrastructure/jira/jira-notifier';
import { dateOnly, issue, unavailableIssue } from '../../helpers/builders';
import { FakeGateway } from '../../helpers/fake-jira-gateway';
import { release, seedPipeline } from '../../helpers/pipeline';

type Seeded = Awaited<ReturnType<typeof seedPipeline>>;

const run = (s: Seeded, id: string) =>
  recomputeCommitment(s.world.deps, { commitmentId: id, trigger: 'test', correlationId: 'c' });

async function baselined(): Promise<Seeded> {
  const s = await seedPipeline();
  for (const id of [s.c101, s.c104, s.c102]) await run(s, id);
  s.world.sentNotifications.length = 0;
  s.world.clock.set('2026-12-12', '12:01:00');
  return s;
}

const slip = (s: Seeded, date = '2027-02-12') => {
  s.jira.issues['PLAT-12'] = release('PLAT-12', '10001', date);
};

describe('what a notification contains', () => {
  it('names the customer, reference, title, transition, dates, reason and next action; never ARR', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    const [n] = s.world.sentNotifications;
    expect(n).toMatchObject({
      customerName: 'Acme Health',
      title: 'Acme Health promise',
      fromStatus: 'ON_TRACK',
      toStatus: 'AT_RISK',
      dueDate: '2027-01-31',
      forecastDate: '2027-02-12',
      nextAction: 'REVIEW_PLAN_OR_RENEGOTIATE',
      issueKey: 'PLAT-12',
    });
    // The handle people see in the ledger (C-101), never the hidden K-xxxxxxxx fallback.
    expect(n?.reference).toMatch(/^C-\d+$/);
    expect(n?.reference).toBe(s.world.commitments.get(s.c101)?.reference);
    expect(n?.explanation).toContain('2027-02-12');
    expect(JSON.stringify(n)).not.toMatch(/24000000|arr/i);
    // the stored claim payload is just as clean
    const row = [...s.world.notifications.values()].find((r) => r.payload !== null);
    expect(row?.payload).not.toMatch(/24000000|"arr"/i);
  });

  it('the marker is deterministic per transition and differs between transitions', () => {
    const key = {
      commitmentId: 'c',
      fromStatus: 'ON_TRACK',
      toStatus: 'AT_RISK',
      onDate: dateOnly('2026-12-12'),
    } as const;
    expect(notificationMarker(key)).toBe(notificationMarker({ ...key }));
    expect(notificationMarker(key)).toMatch(/^kept-[0-9a-f]{16}$/);
    expect(notificationMarker({ ...key, toStatus: 'BREACHED' })).not.toBe(notificationMarker(key));
    expect(notificationMarker({ ...key, onDate: dateOnly('2026-12-13') })).not.toBe(
      notificationMarker(key),
    );
  });
});

describe('policy through the pipeline', () => {
  it('At risk, Breached and recovery each notify once; unchanged re-evaluation never does', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    await run(s, s.c101);
    await run(s, s.c101);
    expect(s.world.sentNotifications.map((n) => n.toStatus)).toEqual(['AT_RISK']);

    s.world.clock.set('2027-02-02', '09:00:00'); // past the contractual date and not delivered
    await run(s, s.c101);
    expect(s.world.sentNotifications.map((n) => n.toStatus)).toEqual(['AT_RISK', 'BREACHED']);

    s.world.clock.set('2027-02-03', '09:00:00');
    s.jira.issues['PLAT-12'] = {
      ...release('PLAT-12', '10001', '2027-02-12'),
      isDone: true,
      resolutionDate: dateOnly('2027-02-03'),
    };
    await run(s, s.c101);
    expect(s.world.sentNotifications.map((n) => n.kind)).toEqual([
      'WORSENED',
      'WORSENED',
      'RECOVERED',
    ]);
  });

  it('a transient fetch failure does not notify', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = 'THROW';
    await run(s, s.c101);
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('UNKNOWN');
    expect(s.world.sentNotifications).toHaveLength(0);
  });

  it('a new risk transition on a later day is a new notification, not a duplicate', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    s.world.clock.set('2026-12-13', '09:00:00');
    slip(s, '2027-01-10');
    await run(s, s.c101); // recovery
    s.world.clock.set('2026-12-14', '09:00:00');
    slip(s);
    await run(s, s.c101); // At risk again, a different day
    expect(s.world.sentNotifications.map((n) => n.kind)).toEqual([
      'WORSENED',
      'RECOVERED',
      'WORSENED',
    ]);
  });
});

describe('Unknown never posts a Jira comment (ADR 0021)', () => {
  // The linked issue is still readable but has neither a due date nor a fix version.
  const noDates = (s: Seeded) => {
    s.jira.issues['PLAT-12'] = issue({ issueId: '10001', issueKey: 'PLAT-12', fixVersions: [] });
  };

  it('At risk becoming Unknown because the dates were removed (INSUFFICIENT_EVIDENCE): no notification, however often it repeats', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    expect(s.world.sentNotifications.map((n) => n.toStatus)).toEqual(['AT_RISK']);
    noDates(s);
    await run(s, s.c101);
    await run(s, s.c101); // the same Jira event processed again
    await run(s, s.c101);
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('UNKNOWN');
    expect(s.world.sentNotifications.map((n) => n.toStatus)).toEqual(['AT_RISK']);
    const unknownClaims = [...s.world.notifications.values()].filter(
      (r) => r.key.toStatus === 'UNKNOWN',
    );
    expect(unknownClaims).toEqual([]);
  });

  it('On track becoming Unknown because the evidence is unavailable (permission lost): no notification', async () => {
    const s = await baselined();
    s.jira.issues['PLAT-12'] = unavailableIssue('PERMISSION_DENIED');
    await run(s, s.c101);
    await run(s, s.c101);
    expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('UNKNOWN');
    expect(s.world.sentNotifications).toHaveLength(0);
  });

  it('the repair never delivers a stored Unknown notification from before this rule', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    const sent = s.world.sentNotifications[0];
    if (sent === undefined) throw new Error('fixture');
    expect(parseNotification(JSON.stringify({ ...sent, kind: 'UNVERIFIED' }))).toBeNull();
  });

  it('a real change still notifies exactly once, by event or by a manual re-evaluation, and a repeat adds nothing', async () => {
    const s = await baselined();
    slip(s);
    const manual = () =>
      recomputeCommitment(s.world.deps, {
        commitmentId: s.c101,
        trigger: 'manual_reevaluate',
        correlationId: 'manual',
      });
    await manual();
    await run(s, s.c101); // the Jira event for the same change
    await manual();
    expect(s.world.sentNotifications.map((n) => n.kind)).toEqual(['WORSENED']);
    const repaired = await repairNotifications(s.world.deps);
    expect(repaired.delivered).toBe(0);
    expect(s.world.sentNotifications).toHaveLength(1);
  });
});

describe('delivery failure modes (state is never "sent" unless the notifier said so)', () => {
  it.each(['INVALID_OWNER', 'NO_TARGET'] as const)(
    '%s is abandoned (no retries) and audited once',
    async (reason) => {
      const s = await baselined();
      s.world.behaviour.notifierReason = reason;
      slip(s);
      const r = await run(s, s.c101);
      expect(r.ok && r.value.kind === 'EVALUATED' && r.value.notification).toBe('FAILED');
      expect(s.world.commitments.get(s.c101)?.riskStatus).toBe('AT_RISK'); // the transition stands
      s.world.behaviour.notifierReason = null;
      s.world.clock.set('2026-12-12', '15:00:00');
      expect(await repairNotifications(s.world.deps)).toEqual({
        delivered: 0,
        stillFailing: 0,
        abandoned: 0,
      });
      expect(s.world.sentNotifications).toHaveLength(0);
      expect(s.world.audit.filter((a) => a.type === 'NOTIFICATION_FAILED')).toHaveLength(1);
    },
  );

  it('an unknown outcome (the post happened, then the call failed) is reconciled, not duplicated', async () => {
    const s = await baselined();
    slip(s);
    // the comment lands in Jira, but the notifier then loses the response and throws
    let first = true;
    const realNotify = s.world.deps.notifier.notifyOwner.bind(s.world.deps.notifier);
    (s.world.deps as { notifier: unknown }).notifier = {
      notifyOwner: async (n: Parameters<typeof realNotify>[0]) => {
        await Promise.resolve();
        const out = await realNotify(n);
        if (first) {
          first = false;
          throw new Error('timeout after the comment was posted');
        }
        return out;
      },
    };
    const r = await run(s, s.c101);
    expect(r.ok && r.value.kind === 'EVALUATED' && r.value.notification).toBe('FAILED');
    expect(s.world.sentNotifications).toHaveLength(1); // it did land

    s.world.clock.set('2026-12-12', '15:00:00');
    expect(await repairNotifications(s.world.deps)).toMatchObject({ delivered: 1 });
    expect(s.world.sentNotifications).toHaveLength(1); // reconciled by marker: still one comment
    expect([...s.world.notifications.values()][0]?.state).toBe('SENT');
  });

  it('a crash after the claim but before the commit: the retry commits, the repair delivers once', async () => {
    const s = await baselined();
    slip(s);
    s.world.behaviour.evaluationAppendFails = true;
    await expect(run(s, s.c101)).rejects.toThrow();
    // the claim was released for the retry, nothing was announced
    expect(s.world.sentNotifications).toHaveLength(0);
    s.world.behaviour.evaluationAppendFails = false;
    const r = await run(s, s.c101);
    expect(r.ok && r.value.kind === 'EVALUATED' && r.value.notification).toBe('SENT');
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('a notification being sent by another worker is not sent twice', async () => {
    const s = await baselined();
    slip(s);
    const results = await Promise.all([run(s, s.c101), run(s, s.c101)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(s.world.sentNotifications).toHaveLength(1);
  });

  it('a corrupted stored payload is abandoned by the repair, never sent', async () => {
    const s = await baselined();
    slip(s);
    s.world.behaviour.notifierFails = true;
    await run(s, s.c101);
    const row = [...s.world.notifications.values()][0];
    if (row !== undefined) row.payload = '{"kind":"WORSENED"}';
    s.world.behaviour.notifierFails = false;
    s.world.clock.set('2026-12-12', '15:00:00');
    expect(await repairNotifications(s.world.deps)).toMatchObject({ delivered: 0, abandoned: 1 });
    expect(s.world.sentNotifications).toHaveLength(0);
  });

  it('claim limits are the documented ones', () => {
    expect(CLAIM).toEqual({ leaseSeconds: 300, maxAttempts: 5 });
  });
});

describe('parseNotification re-validates stored payloads', () => {
  it('accepts what buildNotification produced and rejects anything malformed', async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    const sent = s.world.sentNotifications[0];
    expect(parseNotification(JSON.stringify(sent))).toMatchObject({ customerName: 'Acme Health' });
    for (const bad of [
      'nope',
      '[]',
      '{}',
      JSON.stringify({ ...sent, kind: 'EVIL' }),
      JSON.stringify({ ...sent, toStatus: 'WAT' }),
      JSON.stringify({ ...sent, ownerAccountId: null }),
    ]) {
      expect(parseNotification(bad)).toBeNull();
    }
    expect(buildNotification).toBeTypeOf('function');
  });
});

describe('Jira comment adapter (reconciliation, ADF, no ARR)', () => {
  const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const sleep = () => Promise.resolve();
  const sample = async () => {
    const s = await baselined();
    slip(s);
    await run(s, s.c101);
    const n = s.world.sentNotifications[0];
    if (n === undefined) throw new Error('fixture');
    return n;
  };
  const notifier = (g: FakeGateway) => createJiraOwnerNotifier({ gateway: g, sleep, logger });

  it('posts an ADF comment that @mentions the owner, with the marker and without ARR', async () => {
    const n = await sample();
    const g = new FakeGateway();
    const r = await notifier(g).notifyOwner(n);
    expect(r).toEqual({ delivered: true, commentId: '9000' });
    const body = JSON.stringify(g.comments[0]?.body);
    expect(g.comments[0]?.body).toMatchObject({ type: 'doc', version: 1 });
    expect(body).toContain('"type":"mention"');
    expect(body).toContain(`"id":"${n.ownerAccountId}"`);
    expect(body).toContain(n.notificationKey);
    expect(body).toContain('Acme Health');
    expect(body).not.toMatch(/24000000|\$|arr/i);
    expect(g.calls.find((c) => c.op === 'addComment')?.arg).toBe('PLAT-12');
  });

  it('names the commitment by its C-### handle in the comment text', async () => {
    const n = await sample();
    const g = new FakeGateway();
    await notifier(g).notifyOwner(n);
    const body = JSON.stringify(g.comments[0]?.body);
    expect(body).toMatch(/C-\d+/);
    expect(body).not.toMatch(/K-[0-9A-F]{8}/);
  });

  it('reuses an existing comment carrying the marker instead of posting again', async () => {
    const n = await sample();
    const g = new FakeGateway();
    expect(await notifier(g).notifyOwner(n)).toMatchObject({ delivered: true });
    expect(await notifier(g).notifyOwner(n)).toEqual({ delivered: true, commentId: '9000' });
    expect(g.comments).toHaveLength(1);
  });

  it('a lost response after the post is found by the next attempt', async () => {
    const n = await sample();
    const g = new FakeGateway();
    const real = g.addComment.bind(g);
    let lose = true;
    g.addComment = async (issue, body) => {
      const r = await real(issue, body);
      if (lose) {
        lose = false;
        throw new Error('network timeout');
      }
      return r;
    };
    await expect(notifier(g).notifyOwner(n)).rejects.toThrow();
    expect(await notifier(g).notifyOwner(n)).toMatchObject({ delivered: true });
    expect(g.comments).toHaveLength(1);
  });

  it('if the comment listing fails it throws and does NOT post blind', async () => {
    const n = await sample();
    const g = new FakeGateway();
    g.listResponse = () => ({ status: 500, body: null, retryAfterSeconds: null });
    await expect(notifier(g).notifyOwner(n)).rejects.toThrow(/listing failed/);
    expect(g.comments).toHaveLength(0);
  });

  it.each([
    [403, 'throws'],
    [429, 'throws'],
    [500, 'throws'],
    [400, 'throws'],
  ])('post status %i is surfaced so the claim stays retryable', async (status) => {
    const n = await sample();
    const g = new FakeGateway();
    g.commentResponse = () => ({ status, body: null, retryAfterSeconds: null });
    await expect(notifier(g).notifyOwner(n)).rejects.toThrow(String(status));
  });

  it('a missing issue (404) has no target: never retried', async () => {
    const n = await sample();
    const g = new FakeGateway();
    g.commentResponse = () => ({ status: 404, body: null, retryAfterSeconds: null });
    expect(await notifier(g).notifyOwner(n)).toEqual({ delivered: false, reason: 'NO_TARGET' });
  });

  it('no linked issue and a malformed owner id are reported without any Jira call', async () => {
    const n = await sample();
    const g = new FakeGateway();
    expect(await notifier(g).notifyOwner({ ...n, issueKey: null })).toEqual({
      delivered: false,
      reason: 'NO_TARGET',
    });
    expect(await notifier(g).notifyOwner({ ...n, ownerAccountId: 'x"}</script>' })).toEqual({
      delivered: false,
      reason: 'INVALID_OWNER',
    });
    // ADR 0024: an owner whose account was erased is never @mentioned.
    expect(await notifier(g).notifyOwner({ ...n, ownerAccountId: ERASED_ACCOUNT_ID })).toEqual({
      delivered: false,
      reason: 'INVALID_OWNER',
    });
    expect(g.calls).toHaveLength(0);
  });

  it('looks at the newest comments when an issue has more than a page', async () => {
    const n = await sample();
    const g = new FakeGateway();
    for (let i = 0; i < 150; i += 1)
      g.comments.push({ issue: 'PLAT-12', body: { filler: i }, id: String(i) });
    g.comments.push({
      issue: 'PLAT-12',
      body: { text: `Kept ref ${n.notificationKey}` },
      id: 'mine',
    });
    expect(await notifier(g).notifyOwner(n)).toEqual({ delivered: true, commentId: 'mine' });
    expect(g.calls.filter((c) => c.op === 'listComments')).toHaveLength(2);
    expect(g.calls.some((c) => c.op === 'addComment')).toBe(false);
  });

  it('throttling on the post is retried within the bound, then succeeds', async () => {
    const n = await sample();
    const g = new FakeGateway();
    let calls = 0;
    g.commentResponse = () =>
      calls++ === 0
        ? { status: 429, body: null, retryAfterSeconds: 1 }
        : { status: 201, body: { id: '77' }, retryAfterSeconds: null };
    expect(await notifier(g).notifyOwner(n)).toEqual({ delivered: true, commentId: '77' });
  });
});
