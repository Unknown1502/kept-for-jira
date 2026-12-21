import { describe, expect, it } from 'vitest';

import { SqlAutomationActivity } from '../../../../src/infrastructure/forge-sql/automation-activity';
import { createSqliteHarness } from '../../../helpers/sqlite-executor';

function inbox(
  h: ReturnType<typeof createSqliteHarness>,
  fp: string,
  type: string,
  state: string,
  err: string | null,
): void {
  h.raw(
    `INSERT INTO event_inbox (fingerprint, event_type, state, attempts, last_error, received_at,
       completed_at, updated_at, payload) VALUES (?, ?, ?, 1, ?, '2026-12-16 09:00:00.000',
       ?, '2026-12-16 09:05:00.000', '{"secret":"x"}')`,
    [fp, type, state, err, state === 'COMPLETED' ? '2026-12-16 09:04:00.000' : null],
  );
}

describe('SqlAutomationActivity', () => {
  it('is empty on a fresh install', async () => {
    const h = createSqliteHarness();
    const a = await new SqlAutomationActivity(h.executor).read();
    expect(a.events).toEqual([]);
    expect(a.recentFailures).toEqual([]);
    expect(a.notifications).toEqual({ sent: 0, pending: 0, failed: 0, lastSentAt: null });
    expect(a.acceptances.requested).toBe(0);
  });

  it('counts events by type and state, lists failures with codes only, never payloads', async () => {
    const h = createSqliteHarness();
    inbox(h, 'f1', 'avi:jira:updated:issue', 'COMPLETED', null);
    inbox(h, 'f2', 'avi:jira:updated:issue', 'COMPLETED', null);
    inbox(h, 'f3', 'avi:jira:deleted:issue', 'FAILED_PERMANENT', 'JIRA_UNAVAILABLE');
    const a = await new SqlAutomationActivity(h.executor).read();
    const done = a.events.find((e) => e.state === 'COMPLETED');
    expect(done?.count).toBe(2);
    expect(done?.lastCompletedAt).toBe('2026-12-16T09:04:00.000Z');
    expect(a.recentFailures).toHaveLength(1);
    expect(a.recentFailures[0]).toMatchObject({
      source: 'EVENT',
      name: 'avi:jira:deleted:issue',
      errorCode: 'JIRA_UNAVAILABLE',
    });
    expect(JSON.stringify(a)).not.toContain('secret');
  });

  it('counts notifications and acceptances by state', async () => {
    const h = createSqliteHarness();
    const nid = '11111111-1111-4111-8111-111111111111';
    h.raw(
      `INSERT INTO notification_dedupe (commitment_id, from_status, to_status, on_date,
         delivery_state, attempts, created_at, updated_at) VALUES
         (?, 'ON_TRACK', 'AT_RISK', '2026-12-16', 'SENT', 1, '2026-12-16 09:00:00.000', '2026-12-16 09:01:00.000'),
         (?, 'AT_RISK', 'BREACHED', '2026-12-16', 'FAILED', 3, '2026-12-16 09:00:00.000', '2026-12-16 09:02:00.000')`,
      [nid, nid],
    );
    h.raw(
      `INSERT INTO acceptance (id, commitment_id, delivery_cycle, state, decided_at, created_at, updated_at)
       VALUES (?, ?, 1, 'CONFIRMED', '2026-12-16 10:00:00.000', '2026-12-16 09:00:00.000', '2026-12-16 10:00:00.000')`,
      ['22222222-2222-4222-8222-222222222222', nid],
    );
    const a = await new SqlAutomationActivity(h.executor).read();
    expect(a.notifications).toMatchObject({ sent: 1, failed: 1, pending: 0 });
    expect(a.notifications.lastSentAt).toBe('2026-12-16T09:01:00.000Z');
    expect(a.recentFailures.some((f) => f.source === 'NOTIFICATION')).toBe(true);
    expect(a.acceptances.confirmed).toBe(1);
    expect(a.acceptances.lastDecisionAt).toBe('2026-12-16T10:00:00.000Z');
  });

  it('reads a held acceptance (gap hold, ADR 0022) without failing and without counting it as a decision', async () => {
    const h = createSqliteHarness();
    const cid = '33333333-3333-4333-8333-333333333333';
    h.raw(
      `INSERT INTO acceptance (id, commitment_id, delivery_cycle, state, decided_at, created_at, updated_at)
       VALUES (?, ?, 1, 'GAP_REPORTED', '2026-12-16 10:00:00.000', '2026-12-16 09:00:00.000', '2026-12-16 10:00:00.000'),
              (?, ?, 2, 'AWAITING_REDELIVERY', NULL, '2026-12-16 10:00:01.000', '2026-12-16 10:00:01.000')`,
      ['44444444-4444-4444-8444-444444444444', cid, '55555555-5555-4555-8555-555555555555', cid],
    );
    const a = await new SqlAutomationActivity(h.executor).read();
    expect(a.acceptances).toMatchObject({ gapReported: 1, pending: 0, requested: 0 });
    expect(a.acceptances.lastDecisionAt).toBe('2026-12-16T10:00:00.000Z');
  });
});
