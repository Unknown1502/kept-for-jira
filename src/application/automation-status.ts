import type { IsoInstant } from '../domain/shared/dates';
import { ok } from '../domain/shared/result';
import type { Result } from '../domain/shared/result';
import { getAcceptanceSetup } from './acceptance-setup';
import { LAST_MIGRATION_KEY, LAST_SWEEP_KEY, readRun } from './automation-record';
import type { RunRecord } from './automation-record';
import type { AutomationActivity, Caller, Deps, EventActivity, FailureSample } from './ports';
import { requireAdmin } from './support';

/**
 * Never "Active" on the strength of a manifest entry: every state below is derived from stored
 * evidence (events received, runs recorded, rows written) or from missing configuration.
 */
export type AutomationState = 'OBSERVED' | 'WAITING' | 'ATTENTION' | 'NEEDS_SETUP';

export interface AutomationItem {
  readonly key: string;
  readonly name: string;
  /** What starts it, in words an administrator recognises. */
  readonly trigger: string;
  readonly what: string;
  readonly state: AutomationState;
  /** One sentence of evidence (or of what is missing). */
  readonly evidence: string;
  readonly lastActivityAt: IsoInstant | null;
  readonly counts: readonly { readonly label: string; readonly value: number }[];
  /** Configuration still needed before this can run. */
  readonly required: readonly string[];
  /** Things the app cannot verify from inside Jira. */
  readonly manualChecks: readonly string[];
}

export interface AutomationFailure {
  readonly source: 'EVENT' | 'NOTIFICATION';
  readonly name: string;
  readonly outcome: string;
  readonly errorCode: string | null;
  readonly attempts: number;
  readonly at: IsoInstant;
}

export interface AutomationStatus {
  readonly generatedAt: IsoInstant;
  readonly items: readonly AutomationItem[];
  readonly recentFailures: readonly AutomationFailure[];
  /** Behaviours people may expect that are not built; shown so nothing is implied. */
  readonly notAutomated: readonly string[];
}

const ISSUE_UPDATED = ['avi:jira:updated:issue'];
const ISSUE_DELETED = ['avi:jira:deleted:issue'];
const VERSION_EVENTS = [
  'avi:jira:updated:version',
  'avi:jira:released:version',
  'avi:jira:unreleased:version',
  'avi:jira:deleted:version',
  'avi:jira:merged:version',
];
/** The sweep runs daily; a day and a half without a record means it did not run. */
const SWEEP_OVERDUE_MS = 36 * 60 * 60 * 1000;

const NOT_AUTOMATED: readonly string[] = [
  'A customer’s gap report is recorded in the commitment’s history and the commitment is re-evaluated, but the owner is not messaged about it.',
  'Upcoming-deadline reminders are not sent; the daily check only re-evaluates status.',
  'Reminders for acceptance requests that are still waiting are not sent.',
  'Sync problems are shown here and in the audit trail; they are not sent to anyone.',
  'Events arrive through Jira and can be delayed; nothing here is real-time.',
];

function later(a: IsoInstant | null, b: IsoInstant | null): IsoInstant | null {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
}

interface EventTotals {
  readonly received: number;
  readonly completed: number;
  readonly inFlight: number;
  readonly retrying: number;
  readonly failed: number;
  readonly lastReceivedAt: IsoInstant | null;
  readonly lastCompletedAt: IsoInstant | null;
}

function totals(events: readonly EventActivity[], types: readonly string[]): EventTotals {
  let received = 0;
  let completed = 0;
  let inFlight = 0;
  let retrying = 0;
  let failed = 0;
  let lastReceivedAt: IsoInstant | null = null;
  let lastCompletedAt: IsoInstant | null = null;
  for (const e of events) {
    if (!types.includes(e.eventType)) continue;
    received += e.count;
    if (e.state === 'COMPLETED') completed += e.count;
    else if (e.state === 'FAILED_PERMANENT') failed += e.count;
    else if (e.state === 'RETRY_PENDING') retrying += e.count;
    else inFlight += e.count;
    lastReceivedAt = later(lastReceivedAt, e.lastReceivedAt);
    lastCompletedAt = later(lastCompletedAt, e.lastCompletedAt);
  }
  return { received, completed, inFlight, retrying, failed, lastReceivedAt, lastCompletedAt };
}

function eventItem(
  key: string,
  name: string,
  trigger: string,
  what: string,
  t: EventTotals,
): AutomationItem {
  const base = {
    key,
    name,
    trigger,
    what,
    lastActivityAt: later(t.lastReceivedAt, t.lastCompletedAt),
    counts: [
      { label: 'Received', value: t.received },
      { label: 'Processed', value: t.completed },
      { label: 'Retrying', value: t.retrying + t.inFlight },
      { label: 'Failed', value: t.failed },
    ],
    required: [] as string[],
    manualChecks: [] as string[],
  };
  if (t.received === 0) {
    return {
      ...base,
      state: 'WAITING',
      evidence: 'No matching Jira event has been received yet. This is normal on a new install.',
    };
  }
  if (t.failed > 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: `${String(t.failed)} event(s) failed permanently. The daily check re-evaluates the affected commitments.`,
    };
  }
  if (t.completed === 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: 'Events were received but none has been processed yet.',
    };
  }
  return {
    ...base,
    state: 'OBSERVED',
    evidence: `${String(t.completed)} event(s) processed.`,
  };
}

function sweepItem(record: RunRecord | null, now: IsoInstant): AutomationItem {
  const base = {
    key: 'daily-check',
    name: 'Daily check',
    trigger: 'Every day',
    what: 'Re-evaluates every open commitment, repairs missed events and stored audit entries, and retries failed notifications.',
    required: [] as string[],
    manualChecks: [] as string[],
  };
  if (record === null) {
    return {
      ...base,
      state: 'WAITING',
      evidence: 'The daily check has not recorded a run yet.',
      lastActivityAt: null,
      counts: [],
    };
  }
  const c = record.counts;
  const counts = [
    { label: 'Examined', value: c['examined'] ?? 0 },
    { label: 'Status changes', value: c['statusChanges'] ?? 0 },
    { label: 'Failures', value: c['failures'] ?? 0 },
  ];
  const overdue = Date.parse(now) - Date.parse(record.at) > SWEEP_OVERDUE_MS;
  const trouble =
    (c['failures'] ?? 0) +
    (c['auditsUnsettled'] ?? 0) +
    (c['notificationsStillFailing'] ?? 0) +
    (c['propertiesStillFailing'] ?? 0);
  if (overdue) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: 'The last recorded run is more than a day and a half old.',
      lastActivityAt: record.at,
      counts,
    };
  }
  if (trouble > 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: `The last run finished with ${String(trouble)} item(s) still failing.`,
      lastActivityAt: record.at,
      counts,
    };
  }
  return {
    ...base,
    state: 'OBSERVED',
    evidence: 'The last run finished without failures.',
    lastActivityAt: record.at,
    counts,
  };
}

function migrationItem(record: RunRecord | null): AutomationItem {
  const base = {
    key: 'schema',
    name: 'Storage setup',
    trigger: 'App install or upgrade, and the daily check',
    what: 'Creates and updates the tables Kept stores commitments in. Safe to repeat.',
    required: [] as string[],
    manualChecks: [] as string[],
    counts: [] as { label: string; value: number }[],
  };
  return record === null
    ? {
        ...base,
        state: 'WAITING',
        evidence: 'No storage setup run has been recorded yet.',
        lastActivityAt: null,
      }
    : {
        ...base,
        state: 'OBSERVED',
        evidence: 'Storage setup completed.',
        lastActivityAt: record.at,
      };
}

function notificationItem(a: AutomationActivity): AutomationItem {
  const n = a.notifications;
  const base = {
    key: 'owner-notifications',
    name: 'Owner notifications',
    trigger: 'A commitment gets worse, becomes unverified, or recovers',
    what: 'Comments on the owner’s Jira issue. A notification is sent once per change, and never to customers.',
    lastActivityAt: n.lastSentAt,
    counts: [
      { label: 'Sent', value: n.sent },
      { label: 'In progress', value: n.pending },
      { label: 'Failed', value: n.failed },
    ],
    required: [] as string[],
    manualChecks: [] as string[],
  };
  if (n.failed > 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: `${String(n.failed)} notification(s) failed. They are retried by the daily check.`,
    };
  }
  if (n.sent + n.pending === 0) {
    return {
      ...base,
      state: 'WAITING',
      evidence: 'No commitment has changed status since install, so nothing has been sent.',
    };
  }
  return { ...base, state: 'OBSERVED', evidence: `${String(n.sent)} notification(s) sent.` };
}

function missingSetup(setup: {
  serviceDeskId: string | null;
  requestTypeId: string | null;
  customers: readonly { customerName: string; contactAccountId: string | null }[];
}): string[] {
  const missing: string[] = [];
  if (setup.serviceDeskId === null) missing.push('Choose the service desk for acceptance requests');
  if (setup.requestTypeId === null) missing.push('Choose the request type for acceptance requests');
  const noContact = setup.customers.filter((c) => c.contactAccountId === null).length;
  if (noContact > 0) {
    missing.push(`Add a portal customer for ${String(noContact)} customer(s)`);
  }
  return missing;
}

function acceptanceItem(a: AutomationActivity, missing: readonly string[]): AutomationItem {
  const x = a.acceptances;
  const base = {
    key: 'customer-acceptance',
    name: 'Customer acceptance',
    trigger: 'A commitment’s work is delivered and waits for the customer',
    what: 'Raises a Jira Service Management request for the customer to confirm delivery or report a gap, and records the answer.',
    lastActivityAt: x.lastDecisionAt,
    counts: [
      { label: 'Waiting for customer', value: x.requested },
      { label: 'Confirmed', value: x.confirmed },
      { label: 'Gap reported', value: x.gapReported },
      { label: 'Request failed', value: x.requestFailed },
      { label: 'Being raised', value: x.inFlight },
      { label: 'Needs an Editor', value: x.needsEditor },
    ],
    required: missing,
    manualChecks: [
      'Customers can only open the portal panel when the app’s distribution status in the Developer Console is “Sharing”. Kept cannot check this.',
    ],
  };
  if (missing.length > 0) {
    return {
      ...base,
      state: 'NEEDS_SETUP',
      evidence: 'Acceptance requests cannot be raised until setup is finished.',
    };
  }
  if (x.requestFailed > 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: `${String(x.requestFailed)} request(s) could not be raised. Check Settings and retry.`,
    };
  }
  if (x.needsEditor > 0) {
    return {
      ...base,
      state: 'ATTENTION',
      evidence: `${String(x.needsEditor)} request(s) have an unknown or refused outcome. Kept sends nothing more until an Editor checks the service desk and decides.`,
    };
  }
  if (x.requested + x.confirmed + x.gapReported + x.pending + x.inFlight === 0) {
    return {
      ...base,
      state: 'WAITING',
      evidence: 'Setup is complete. No acceptance request has been raised yet.',
    };
  }
  return {
    ...base,
    state: 'OBSERVED',
    evidence: `${String(x.confirmed + x.gapReported)} customer answer(s) recorded.`,
  };
}

function toFailure(f: FailureSample): AutomationFailure {
  return {
    source: f.source,
    name: f.name,
    outcome: f.state,
    errorCode: f.errorCode,
    attempts: f.attempts,
    at: f.at,
  };
}

/** Administrators only: what each automation has actually done, and what it still needs. */
export async function getAutomationStatus(
  deps: Deps,
  caller: Caller,
): Promise<Result<AutomationStatus>> {
  const allowed = await requireAdmin(deps, caller);
  if (!allowed.ok) return allowed;

  const now = deps.clock.now();
  const [activity, sweep, migration, setup] = await Promise.all([
    deps.automation.read(),
    readRun(deps.settings, LAST_SWEEP_KEY),
    readRun(deps.settings, LAST_MIGRATION_KEY),
    getAcceptanceSetup(deps, caller),
  ]);
  const missing = setup.ok ? missingSetup(setup.value) : ['Acceptance setup could not be read'];

  const items: AutomationItem[] = [
    eventItem(
      'issue-changes',
      'Linked issue changes',
      'A Jira issue is updated',
      'Finds the commitments that use the issue, fetches fresh evidence from Jira, recalculates the forecast and records the result.',
      totals(activity.events, ISSUE_UPDATED),
    ),
    eventItem(
      'issue-deleted',
      'Deleted issues',
      'A Jira issue is deleted',
      'Re-evaluates commitments that used the issue; evidence that can no longer be read is not trusted.',
      totals(activity.events, ISSUE_DELETED),
    ),
    eventItem(
      'release-changes',
      'Release changes',
      'A Jira version is updated, released, unreleased, merged or deleted',
      'Recalculates commitments whose delivery depends on that release.',
      totals(activity.events, VERSION_EVENTS),
    ),
    sweepItem(sweep, now),
    migrationItem(migration),
    notificationItem(activity),
    acceptanceItem(activity, missing),
  ];

  return ok({
    generatedAt: now,
    items,
    recentFailures: activity.recentFailures.map(toFailure),
    notAutomated: NOT_AUTOMATED,
  });
}
