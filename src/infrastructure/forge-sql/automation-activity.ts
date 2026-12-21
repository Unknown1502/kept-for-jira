import type {
  AcceptanceActivity,
  AutomationActivity,
  AutomationActivityReader,
  EventActivity,
  FailureSample,
  InboxState,
  NotificationActivity,
} from '../../application/ports';
import { RowReader } from './row-reader';
import type { SqlExecutor } from './sql-executor';

const INBOX_STATES = [
  'PENDING',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'RETRY_PENDING',
  'FAILED_PERMANENT',
] as const satisfies readonly InboxState[];

const FAILURE_LIMIT = 10;

/**
 * Evidence for the Automation Center: aggregate counts and a few error codes only. It selects no
 * payload, contract text, ARR or notes, so nothing sensitive can reach the status response.
 */
export class SqlAutomationActivity implements AutomationActivityReader {
  constructor(private readonly db: SqlExecutor) {}

  async read(): Promise<AutomationActivity> {
    const [events, recentFailures, notifications, acceptances] = await Promise.all([
      this.events(),
      this.failures(),
      this.notifications(),
      this.acceptances(),
    ]);
    return { events, recentFailures, notifications, acceptances };
  }

  private async events(): Promise<readonly EventActivity[]> {
    const rows = await this.db.query(
      `SELECT event_type, state, COUNT(*) AS n, MAX(received_at) AS last_received,
              MAX(completed_at) AS last_completed
         FROM event_inbox GROUP BY event_type, state`,
      [],
    );
    return rows.map((row) => {
      const r = new RowReader('event_inbox', row);
      return {
        eventType: r.string('event_type', 48),
        state: r.oneOf('state', INBOX_STATES),
        count: r.int('n'),
        lastReceivedAt: r.instantOrNull('last_received'),
        lastCompletedAt: r.instantOrNull('last_completed'),
      };
    });
  }

  private async failures(): Promise<readonly FailureSample[]> {
    const events = await this.db.query(
      `SELECT event_type, state, last_error, attempts, updated_at FROM event_inbox
        WHERE state IN ('FAILED_PERMANENT', 'RETRY_PENDING') AND last_error IS NOT NULL
        ORDER BY updated_at DESC LIMIT ${FAILURE_LIMIT}`,
      [],
    );
    const notifications = await this.db.query(
      `SELECT to_status, delivery_state, attempts, updated_at FROM notification_dedupe
        WHERE delivery_state = 'FAILED' ORDER BY updated_at DESC LIMIT ${FAILURE_LIMIT}`,
      [],
    );
    const samples: FailureSample[] = [
      ...events.map((row): FailureSample => {
        const r = new RowReader('event_inbox', row);
        return {
          source: 'EVENT',
          name: r.string('event_type', 48),
          state: r.string('state', 20),
          errorCode: r.stringOrNull('last_error', 64),
          attempts: r.int('attempts'),
          at: r.instant('updated_at'),
        };
      }),
      ...notifications.map((row): FailureSample => {
        const r = new RowReader('notification_dedupe', row);
        return {
          source: 'NOTIFICATION',
          name: r.string('to_status', 20),
          state: r.string('delivery_state', 16),
          errorCode: null,
          attempts: r.int('attempts'),
          at: r.instant('updated_at'),
        };
      }),
    ];
    return samples.sort((a, b) => b.at.localeCompare(a.at)).slice(0, FAILURE_LIMIT);
  }

  private async notifications(): Promise<NotificationActivity> {
    const rows = await this.db.query(
      `SELECT delivery_state, COUNT(*) AS n, MAX(updated_at) AS last_at
         FROM notification_dedupe GROUP BY delivery_state`,
      [],
    );
    let sent = 0;
    let pending = 0;
    let failed = 0;
    let lastSentAt: NotificationActivity['lastSentAt'] = null;
    for (const row of rows) {
      const r = new RowReader('notification_dedupe', row);
      const state = r.oneOf('delivery_state', ['PENDING', 'SENT', 'FAILED'] as const);
      const n = r.int('n');
      if (state === 'SENT') {
        sent += n;
        lastSentAt = r.instantOrNull('last_at');
      } else if (state === 'PENDING') pending += n;
      else failed += n;
    }
    return { sent, pending, failed, lastSentAt };
  }

  private async acceptances(): Promise<AcceptanceActivity> {
    const rows = await this.db.query(
      `SELECT state, COUNT(*) AS n, MAX(decided_at) AS last_decided
         FROM acceptance GROUP BY state`,
      [],
    );
    const counts = {
      pending: 0,
      requested: 0,
      confirmed: 0,
      gapReported: 0,
      requestFailed: 0,
      needsEditor: 0,
      inFlight: 0,
    };
    let lastDecisionAt: AcceptanceActivity['lastDecisionAt'] = null;
    for (const row of rows) {
      const r = new RowReader('acceptance', row);
      const state = r.oneOf('state', [
        'PENDING_REQUEST',
        'REQUESTED',
        'CONFIRMED',
        'GAP_REPORTED',
        'REQUEST_FAILED',
        'AWAITING_REDELIVERY',
        'REQUESTING',
        'REQUEST_DISPATCHED',
        'REQUEST_OUTCOME_UNKNOWN',
        'REQUEST_REFUSED',
      ] as const);
      const n = r.int('n');
      if (state === 'PENDING_REQUEST') counts.pending += n;
      else if (state === 'REQUESTED') counts.requested += n;
      else if (state === 'REQUEST_FAILED') counts.requestFailed += n;
      // ADR 0023: a claimed or dispatched request is in flight; an unknown or refused one needs an Editor.
      else if (state === 'REQUESTING' || state === 'REQUEST_DISPATCHED') counts.inFlight += n;
      else if (state === 'REQUEST_OUTCOME_UNKNOWN' || state === 'REQUEST_REFUSED') {
        counts.needsEditor += n;
      } else if (state === 'AWAITING_REDELIVERY') {
        // A held cycle (ADR 0022) is not a request and not a decision: the gap report that caused it
        // is already counted as GAP_REPORTED on the previous cycle.
      } else {
        if (state === 'CONFIRMED') counts.confirmed += n;
        else counts.gapReported += n;
        const at = r.instantOrNull('last_decided');
        if (at !== null && (lastDecisionAt === null || at > lastDecisionAt)) lastDecisionAt = at;
      }
    }
    return { ...counts, lastDecisionAt };
  }
}
