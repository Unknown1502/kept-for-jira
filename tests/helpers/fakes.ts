/**
 * In-memory implementations of the application ports, for tests only. They reproduce the
 * semantics the SQL adapters must provide (compare-and-set, unique keys, idempotent appends), so
 * the same behaviour is asserted here and — once a real Forge SQL site exists — by the adapter
 * contract tests. Production code must never import from tests/.
 */
import type { AuditEvent } from '../../src/domain/audit/audit-event';
import type { Commitment } from '../../src/domain/commitments/commitment.entity';
import type { DeliveryFacts, EvaluationStatus } from '../../src/domain/forecast/forecast.types';
import type { IssueEvidence } from '../../src/domain/forecast/evidence-quality';
import type { DateOnly, IsoInstant } from '../../src/domain/shared/dates';
import { DispatchTicket } from '../../src/application/dispatch-ticket';
import type { NotConfigured } from '../../src/application/acceptance-config';
import { summarySuffix } from '../../src/domain/commitments/acceptance-marker';
import type {
  ReleaseVersion,
  Acceptance,
  AcceptanceClaim,
  AcceptanceState,
  CreateOutcome,
  RequestCandidate,
  CasResult,
  ClaimResult,
  CommitmentFilter,
  CommitmentWriteResult,
  EventActivity,
  CommitmentLink,
  Deps,
  DiscoveredIssue,
  InboxRecord,
  KeptIssueProperty,
  NotificationKey,
  OwnerNotification,
  Page,
  PageRequest,
  StoredEvaluation,
} from '../../src/application/ports';
import { dateOnly, instant } from './builders';

export interface TestClock {
  nowValue: IsoInstant;
  todayValue: DateOnly;
  now(): IsoInstant;
  today(): DateOnly;
  set(day: string, time?: string): void;
}

export function makeClock(day = '2026-12-12', time = '12:00:00'): TestClock {
  const clock: TestClock = {
    nowValue: instant(`${day}T${time}Z`),
    todayValue: dateOnly(day),
    now: () => clock.nowValue,
    today: () => clock.todayValue,
    set(d, t = '12:00:00') {
      clock.nowValue = instant(`${d}T${t}Z`);
      clock.todayValue = dateOnly(d);
    },
  };
  return clock;
}

/** A request as the fake JSM holds it (what a create made, whether or not Kept recorded it). */
export interface FakeJsmIssue {
  key: string;
  id: string;
  summary: string;
  reporter: string;
  creatorIsApp: boolean;
  createdAt: IsoInstant;
}

/** What one create call does in the fake JSM. `HANG_*` never returns: the process "died" there. */
export type DispatchBehaviour =
  | { kind: 'CREATE' }
  | { kind: 'REFUSE'; status: number }
  | { kind: 'UNKNOWN_NOT_CREATED'; code?: string }
  | { kind: 'CREATE_THEN_UNKNOWN'; code?: string }
  | { kind: 'CREATE_THEN_HANG' }
  | { kind: 'HANG_BEFORE_SEND' }
  | { kind: 'HOLD'; release: Promise<void> };

export interface FakeWorld {
  deps: Deps;
  /** Claim columns by acceptance id (v014 to v017). */
  claims: Map<string, { -readonly [K in keyof AcceptanceClaim]: AcceptanceClaim[K] }>;
  /** Every request the fake JSM holds. */
  jsmIssues: FakeJsmIssue[];
  lookupCalls: { marker: string; deliveryCycle: number }[];
  clock: TestClock;
  editors: Set<string>;
  admins: Set<string>;
  /** The outbox column: audit events committed with a row but not yet copied to `audit`. */
  pendingAudit: Map<string, AuditEvent>;
  commitments: Map<string, Commitment>;
  links: Map<string, CommitmentLink>;
  evaluations: StoredEvaluation[];
  audit: AuditEvent[];
  notifications: Map<
    string,
    {
      state: 'PENDING' | 'SENT' | 'FAILED';
      attempts: number;
      leaseUntil: number;
      payload: string | null;
      key: NotificationKey;
      commentId?: string | null;
    }
  >;
  inbox: Map<string, InboxRecord>;
  eventQueue: string[];
  propertyDirty: Map<string, { dirtyAt: IsoInstant; attempts: number; lastError: string | null }>;
  /** Scripted Jira answers for the event worker (issue -> parent id, version -> issue ids). */
  resolver: {
    parents: Map<string, string | null>;
    versions: Map<string, string[] | string>;
    versionsTruncated: boolean;
  };
  acceptances: Map<string, Acceptance>;
  settings: Map<string, string>;
  pendingSettingsAudit: AuditEvent | null;
  sentNotifications: OwnerNotification[];
  properties: Map<string, KeptIssueProperty | null>;
  queued: { id: string; reason: string }[];
  gatewayCalls: { commitmentId: string; deliveryCycle: number; marker?: string }[];
  logs: { level: string; event: string; fields: Record<string, unknown> }[];
  discoveryCalls: { who: string; jql: string; extraFields: string[]; limit: number }[];
  /** Mutable knobs the tests flip to simulate platform behaviour. */
  behaviour: {
    facts: DeliveryFacts | (() => DeliveryFacts | Promise<DeliveryFacts>);
    /** What the evidence reader returns. `null` = every linked issue answers FAILED; 'THROW' = it throws. */
    evidence: readonly IssueEvidence[] | 'THROW' | null;
    /** Versions per project key, or the failure Jira answers with. Unlisted project = NOT_FOUND. */
    releases: Map<
      string,
      | readonly ReleaseVersion[]
      | 'PERMISSION_DENIED'
      | 'NOT_FOUND'
      | 'RATE_LIMITED'
      | 'FETCH_FAILED'
    >;
    releasesTruncated: boolean;
    notifierFails: boolean;
    enqueueEventFails: boolean;
    notifierReason: 'NOT_CONNECTED' | 'INVALID_OWNER' | 'NO_TARGET' | null;
    notifierNotConnected: boolean;
    gatewayFails: boolean;
    /** Settings the preflight reports as missing (no JSM call is made). */
    preflightMissing: NotConfigured | null;
    /** Called before every create; defaults to creating the request. */
    dispatch: (call: { commitmentId: string; deliveryCycle: number }) => DispatchBehaviour;
    /** The preflight never returns (the worker died between claim and fence). */
    preflightHangs: boolean;
    /** The preflight waits for this before answering (a stalled worker that resumes later). */
    preflightHold: Promise<void> | null;
    /**
     * Awaited before every claim-path repository call, to interleave workers (or, by never resolving,
     * to kill the calling worker at exactly that point).
     */
    jitter: (() => Promise<void>) | null;
    lookupFails: boolean;
    /** The next N lookups return nothing although the request exists (index lag). */
    lookupBlind: number;
    /** Extra candidates every lookup returns (near-miss fixtures). */
    lookupExtra: RequestCandidate[];
    /** The next recordCreated fails with a SQL error (the request exists, the write did not land). */
    recordCreatedFails: number;
    schemaReady: boolean;
    /** Markers handed out before the counter takes over (collision tests). */
    markerQueue: string[];
    propertyWriteFails: boolean;
    evaluationAppendFails: boolean;
    queueFails: boolean;
    editorCheckThrows: boolean;
    /** Simulates the audit-table write failing after the commitment change committed. */
    auditAppendFails: boolean;
    settleFails: boolean;
    settingsWriteFails: boolean;
    linkWriteFails: boolean;
    searchFails: boolean;
    /** What discovery JQL returns, or the failure it reports. */
    discovery:
      DiscoveredIssue[] | 'INVALID_QUERY' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
    reporterAccountId: string;
    resolvable: Map<string, { issueId: string; issueKey: string } | 'PERMISSION_DENIED'>;
  };
}

function nk(k: NotificationKey): string {
  return `${k.commitmentId}|${k.fromStatus}|${k.toStatus}|${k.onDate}`;
}

export function makeWorld(options: { clock?: TestClock; idPrefix?: string } = {}): FakeWorld {
  const clock = options.clock ?? makeClock();
  let idCounter = 0;
  let markerCounter = 0;
  const world = {
    claims: new Map(),
    jsmIssues: [] as FakeJsmIssue[],
    lookupCalls: [] as { marker: string; deliveryCycle: number }[],
    clock,
    editors: new Set<string>(['acct-editor-1']),
    admins: new Set<string>(['acct-admin-1']),
    pendingAudit: new Map<string, AuditEvent>(),
    commitments: new Map<string, Commitment>(),
    links: new Map<string, CommitmentLink>(),
    evaluations: [] as StoredEvaluation[],
    audit: [] as AuditEvent[],
    notifications: new Map(),
    inbox: new Map<string, InboxRecord>(),
    eventQueue: [] as string[],
    propertyDirty: new Map(),
    resolver: { parents: new Map(), versions: new Map(), versionsTruncated: false },
    acceptances: new Map<string, Acceptance>(),
    settings: new Map<string, string>(),
    pendingSettingsAudit: null,
    sentNotifications: [] as OwnerNotification[],
    properties: new Map<string, KeptIssueProperty | null>(),
    queued: [] as { id: string; reason: string }[],
    gatewayCalls: [] as { commitmentId: string; deliveryCycle: number; marker?: string }[],
    logs: [] as { level: string; event: string; fields: Record<string, unknown> }[],
    discoveryCalls: [] as { who: string; jql: string; extraFields: string[]; limit: number }[],
    behaviour: {
      facts: {
        outcome: 'UNAVAILABLE',
        fetchedAt: clock.now(),
        reason: 'FETCH_FAILED',
        detail: 'unset',
      } as DeliveryFacts | (() => DeliveryFacts | Promise<DeliveryFacts>),
      evidence: null,
      releases: new Map(),
      releasesTruncated: false,
      notifierFails: false,
      enqueueEventFails: false,
      notifierReason: null,
      notifierNotConnected: false,
      gatewayFails: false,
      preflightMissing: null,
      dispatch: () => ({ kind: 'CREATE' }),
      preflightHangs: false,
      preflightHold: null,
      jitter: null,
      lookupFails: false,
      lookupBlind: 0,
      lookupExtra: [],
      recordCreatedFails: 0,
      schemaReady: true,
      markerQueue: [],
      propertyWriteFails: false,
      evaluationAppendFails: false,
      queueFails: false,
      editorCheckThrows: false,
      auditAppendFails: false,
      settleFails: false,
      settingsWriteFails: false,
      linkWriteFails: false,
      searchFails: false,
      discovery: [],
      reporterAccountId: 'acct-customer-1',
      resolvable: new Map<string, { issueId: string; issueKey: string } | 'PERMISSION_DENIED'>(),
    },
  } as unknown as FakeWorld;

  const log = (level: string) => (event: string, fields: Record<string, unknown>) => {
    world.logs.push({ level, event, fields });
  };

  const linkKey = (c: string, i: string) => `${c}|${i}`;
  const sameStr = (v: string | undefined, f: readonly string[] | undefined) =>
    f === undefined || (v !== undefined && f.includes(v));

  const deps: Deps = {
    clock,
    ids: () => {
      idCounter += 1;
      const n = idCounter.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${n}`;
    },
    logger: {
      info: log('info'),
      warn: log('warn'),
      error: log('error'),
    },
    authorizer: {
      isEditor: (accountId) => {
        if (world.behaviour.editorCheckThrows) return Promise.reject(new Error('directory down'));
        return Promise.resolve(world.editors.has(accountId));
      },
      isJiraAdmin: (accountId) => Promise.resolve(world.admins.has(accountId)),
    },
    commitments: {
      insert: (c, audit) => {
        if (world.commitments.has(c.id)) return Promise.reject(new Error('duplicate id'));
        world.commitments.set(c.id, c);
        world.pendingAudit.set(c.id, audit);
        return Promise.resolve();
      },
      getById: (id) => Promise.resolve(world.commitments.get(id) ?? null),
      update: (next, expected, audit): Promise<CommitmentWriteResult> => {
        const cur = world.commitments.get(next.id);
        if (cur === undefined) return Promise.resolve('NOT_FOUND');
        if (cur.rowVersion !== expected) return Promise.resolve('CONFLICT');
        if (world.pendingAudit.has(next.id)) return Promise.resolve('AUDIT_PENDING');
        world.commitments.set(next.id, next);
        world.pendingAudit.set(next.id, audit);
        return Promise.resolve('OK');
      },
      getPendingAudit: (id) => Promise.resolve(world.pendingAudit.get(id) ?? null),
      listPendingAudits: (limit) =>
        Promise.resolve(
          [...world.pendingAudit.entries()]
            .slice(0, limit)
            .map(([commitmentId, event]) => ({ commitmentId, event })),
        ),
      settlePendingAudit: (id, auditId) => {
        if (world.behaviour.settleFails) return Promise.reject(new Error('tidb timeout'));
        if (world.pendingAudit.get(id)?.id === auditId) world.pendingAudit.delete(id);
        return Promise.resolve();
      },
      setRiskStatus: (id, expected, next): Promise<CasResult> => {
        const cur = world.commitments.get(id);
        if (cur === undefined) return Promise.resolve('NOT_FOUND');
        if (cur.riskStatus !== expected) return Promise.resolve('CONFLICT');
        world.commitments.set(id, { ...cur, riskStatus: next });
        return Promise.resolve('OK');
      },
      list: (filter: CommitmentFilter, page: PageRequest): Promise<Page<Commitment>> => {
        let items = [...world.commitments.values()].filter(
          (c) =>
            sameStr(c.lifecycleState, filter.lifecycle) &&
            sameStr(c.riskStatus, filter.riskStatus) &&
            (filter.ownerAccountId === undefined || c.ownerAccountId === filter.ownerAccountId) &&
            (filter.customerKey === undefined || c.customerKey === filter.customerKey),
        );
        const key = page.sortBy;
        items = items.sort(
          (a, b) => String(a[key]).localeCompare(String(b[key])) || a.id.localeCompare(b.id),
        );
        if (page.direction === 'desc') items.reverse();
        return Promise.resolve({
          items: items.slice(page.offset, page.offset + page.limit),
          total: items.length,
        });
      },
      listOpen: (after, limit) =>
        Promise.resolve(
          [...world.commitments.values()]
            .filter(
              (c) =>
                c.lifecycleState === 'ACTIVE' ||
                c.lifecycleState === 'DELIVERED_PENDING_ACCEPTANCE',
            )
            .filter((c) => after === null || c.id > after)
            .sort((a, b) => a.id.localeCompare(b.id))
            .slice(0, limit),
        ),
      listByReference: (reference) =>
        Promise.resolve(
          [...world.commitments.values()]
            .filter((c) => c.reference === reference)
            .sort((a, b) => a.id.localeCompare(b.id)),
        ),
    },
    links: {
      add: (link) => {
        if (world.behaviour.linkWriteFails) return Promise.reject(new Error('tidb timeout'));
        const k = linkKey(link.commitmentId, link.issueId);
        const existing = world.links.get(k);
        if (existing?.removedAt === null) return Promise.resolve(existing);
        world.links.set(k, link);
        return Promise.resolve(link);
      },
      remove: (c, i, by, at) => {
        if (world.behaviour.linkWriteFails) return Promise.reject(new Error('tidb timeout'));
        const k = linkKey(c, i);
        const existing = world.links.get(k);
        if (existing?.removedAt !== null) return Promise.resolve(false);
        world.links.set(k, { ...existing, removedAt: at, removedBy: by });
        return Promise.resolve(true);
      },
      listActive: (c) =>
        Promise.resolve(
          [...world.links.values()].filter((l) => l.commitmentId === c && l.removedAt === null),
        ),
      commitmentIdsForIssue: (i) =>
        Promise.resolve([
          ...new Set(
            [...world.links.values()]
              .filter((l) => l.issueId === i && l.removedAt === null)
              .map((l) => l.commitmentId),
          ),
        ]),
    },
    evaluations: {
      append: (e) => {
        if (world.behaviour.evaluationAppendFails) return Promise.reject(new Error('TiDB timeout'));
        if (!world.evaluations.some((x) => x.id === e.id)) world.evaluations.push(e);
        return Promise.resolve();
      },
      latest: (c) =>
        Promise.resolve(
          [...world.evaluations]
            .filter((e) => e.commitmentId === c)
            .sort((a, b) => a.computedAt.localeCompare(b.computedAt))
            .at(-1) ?? null,
        ),
      history: (c, limit) =>
        Promise.resolve(
          world.evaluations
            .map((e, i) => ({ e, i }))
            .filter(({ e }) => e.commitmentId === c)
            .sort((a, b) => b.e.computedAt.localeCompare(a.e.computedAt) || b.i - a.i)
            .slice(0, limit)
            .map(({ e }) => e),
        ),
      latestFor: (ids) => {
        const out = new Map<string, StoredEvaluation>();
        for (const id of ids) {
          const e = [...world.evaluations]
            .filter((x) => x.commitmentId === id)
            .sort((a, b) => a.computedAt.localeCompare(b.computedAt))
            .at(-1);
          if (e !== undefined) out.set(id, e);
        }
        return Promise.resolve(out);
      },
    },
    audit: {
      append: (e) => {
        if (world.behaviour.auditAppendFails) return Promise.reject(new Error('tidb timeout'));
        if (!world.audit.some((x) => x.id === e.id)) world.audit.push(e);
        return Promise.resolve();
      },
      listByCommitment: (c, limit) =>
        Promise.resolve(world.audit.filter((e) => e.commitmentId === c).slice(-limit)),
    },
    notifications: {
      claim: (key, now, opts, payload): Promise<ClaimResult> => {
        const k = nk(key);
        const nowMs = Date.parse(now);
        const cur = world.notifications.get(k);
        if (cur === undefined) {
          world.notifications.set(k, {
            state: 'PENDING',
            attempts: 1,
            leaseUntil: nowMs + opts.leaseSeconds * 1000,
            payload,
            key,
          });
          return Promise.resolve('CLAIMED');
        }
        if (cur.state === 'SENT') return Promise.resolve('ALREADY_SENT');
        if (cur.state === 'PENDING' && cur.leaseUntil > nowMs)
          return Promise.resolve('IN_PROGRESS');
        if (cur.attempts >= opts.maxAttempts) return Promise.resolve('EXHAUSTED');
        world.notifications.set(k, {
          ...cur,
          state: 'PENDING',
          attempts: cur.attempts + 1,
          leaseUntil: nowMs + opts.leaseSeconds * 1000,
        });
        return Promise.resolve('CLAIMED');
      },
      markSent: (key, commentId) => {
        const cur = world.notifications.get(nk(key));
        if (cur !== undefined) {
          cur.state = 'SENT';
          cur.commentId = commentId;
        }
        return Promise.resolve();
      },
      markFailed: (key) => {
        const cur = world.notifications.get(nk(key));
        if (cur !== undefined) cur.state = 'FAILED';
        return Promise.resolve();
      },
      markAbandoned: (key) => {
        const cur = world.notifications.get(nk(key));
        if (cur !== undefined && cur.state !== 'SENT') {
          cur.state = 'FAILED';
          cur.attempts = 1_000;
        }
        return Promise.resolve();
      },
      listRecoverable: (now, opts, limit) =>
        Promise.resolve(
          [...world.notifications.values()]
            .filter(
              (n) =>
                n.state !== 'SENT' &&
                n.payload !== null &&
                n.attempts < opts.maxAttempts &&
                n.leaseUntil <= Date.parse(now),
            )
            .slice(0, limit)
            .map((n) => ({ key: n.key, payload: n.payload as string })),
        ),
    },
    inbox: {
      register: (e) => {
        if (world.inbox.has(e.fingerprint)) return Promise.resolve('EXISTS');
        world.inbox.set(e.fingerprint, {
          fingerprint: e.fingerprint,
          eventType: e.eventType,
          state: 'PENDING',
          attempts: 0,
          lastError: null,
          eventAt: e.eventAt,
          receivedAt: e.receivedAt,
          queuedAt: null,
          startedAt: null,
          updatedAt: e.receivedAt,
          payload: e.payload,
        });
        return Promise.resolve('NEW');
      },
      get: (fp) => Promise.resolve(world.inbox.get(fp) ?? null),
      markQueued: (fp, at) => {
        const r = world.inbox.get(fp);
        if (r !== undefined && (r.state === 'PENDING' || r.state === 'RETRY_PENDING')) {
          world.inbox.set(fp, { ...r, state: 'QUEUED', queuedAt: at, updatedAt: at });
        }
        return Promise.resolve();
      },
      claimProcessing: (fp, at, lease) => {
        const r = world.inbox.get(fp);
        if (r === undefined) return Promise.resolve(false);
        const stale =
          r.state === 'PROCESSING' && Date.parse(r.updatedAt) <= Date.parse(at) - lease * 1000;
        if (
          r.state === 'COMPLETED' ||
          r.state === 'FAILED_PERMANENT' ||
          (r.state === 'PROCESSING' && !stale)
        ) {
          return Promise.resolve(false);
        }
        world.inbox.set(fp, {
          ...r,
          state: 'PROCESSING',
          attempts: r.attempts + 1,
          startedAt: at,
          updatedAt: at,
        });
        return Promise.resolve(true);
      },
      markCompleted: (fp, at) => {
        const r = world.inbox.get(fp);
        if (r !== undefined)
          world.inbox.set(fp, { ...r, state: 'COMPLETED', lastError: null, updatedAt: at });
        return Promise.resolve();
      },
      markRetry: (fp, at, code) => {
        const r = world.inbox.get(fp);
        if (r !== undefined && r.state !== 'COMPLETED') {
          world.inbox.set(fp, { ...r, state: 'RETRY_PENDING', lastError: code, updatedAt: at });
        }
        return Promise.resolve();
      },
      markFailed: (fp, at, code) => {
        const r = world.inbox.get(fp);
        if (r !== undefined && r.state !== 'COMPLETED') {
          world.inbox.set(fp, { ...r, state: 'FAILED_PERMANENT', lastError: code, updatedAt: at });
        }
        return Promise.resolve();
      },
      listStalled: (now, olderThan, limit) =>
        Promise.resolve(
          [...world.inbox.values()]
            .filter(
              (r) =>
                ['PENDING', 'QUEUED', 'RETRY_PENDING', 'PROCESSING'].includes(r.state) &&
                Date.parse(r.updatedAt) <= Date.parse(now) - olderThan * 1000,
            )
            .slice(0, limit),
        ),
      purge: (before, limit) => {
        let n = 0;
        for (const [fp, r] of world.inbox) {
          if (n >= limit) break;
          if (
            (r.state === 'COMPLETED' || r.state === 'FAILED_PERMANENT') &&
            Date.parse(r.updatedAt) <= Date.parse(before)
          ) {
            world.inbox.delete(fp);
            n += 1;
          }
        }
        return Promise.resolve(n);
      },
    },
    propertySync: {
      markDirty: (issueId, at) => {
        const cur = world.propertyDirty.get(issueId);
        world.propertyDirty.set(issueId, {
          dirtyAt: at,
          attempts: cur?.attempts ?? 0,
          lastError: cur?.lastError ?? null,
        });
        return Promise.resolve();
      },
      listDirty: (limit) =>
        Promise.resolve(
          [...world.propertyDirty.entries()]
            .slice(0, limit)
            .map(([issueId, v]) => ({ issueId, dirtyAt: v.dirtyAt })),
        ),
      clear: (issueId, dirtyAt) => {
        if (world.propertyDirty.get(issueId)?.dirtyAt === dirtyAt)
          world.propertyDirty.delete(issueId);
        return Promise.resolve();
      },
      recordFailure: (issueId, code) => {
        const cur = world.propertyDirty.get(issueId);
        if (cur !== undefined)
          world.propertyDirty.set(issueId, { ...cur, attempts: cur.attempts + 1, lastError: code });
        return Promise.resolve();
      },
    },
    eventResolver: {
      parentOf: (id) => {
        const v = world.resolver.parents.get(id);
        if (typeof v === 'string' && v.startsWith('ERR:')) {
          return Promise.resolve({ ok: false, reason: v.slice(4) as 'NOT_FOUND' });
        }
        return Promise.resolve({ ok: true, parentId: v ?? null });
      },
      issuesWithVersion: (id) => {
        const v = world.resolver.versions.get(id);
        if (v === undefined || v === 'ERR:NOT_FOUND')
          return Promise.resolve({ ok: false, reason: 'NOT_FOUND' });
        if (typeof v === 'string')
          return Promise.resolve({ ok: false, reason: v.slice(4) as 'RATE_LIMITED' });
        return Promise.resolve({
          ok: true,
          issueIds: v,
          truncated: world.resolver.versionsTruncated,
        });
      },
    },
    automation: {
      read: () => {
        const acc = [...world.acceptances.values()];
        const by = (state: string): number => acc.filter((a) => a.state === state).length;
        const events = new Map<string, EventActivity>();
        for (const r of world.inbox.values()) {
          const k = r.eventType + '|' + r.state;
          const cur = events.get(k);
          events.set(k, {
            eventType: r.eventType,
            state: r.state,
            count: (cur?.count ?? 0) + 1,
            lastReceivedAt: r.receivedAt,
            lastCompletedAt: r.state === 'COMPLETED' ? r.updatedAt : null,
          });
        }
        const sent = world.sentNotifications.length;
        return Promise.resolve({
          events: [...events.values()],
          recentFailures: [],
          notifications: { sent, pending: 0, failed: 0, lastSentAt: null },
          acceptances: {
            pending: by('PENDING_REQUEST'),
            requested: by('REQUESTED'),
            confirmed: by('CONFIRMED'),
            gapReported: by('GAP_REPORTED'),
            requestFailed: by('REQUEST_FAILED'),
            needsEditor: by('REQUEST_OUTCOME_UNKNOWN') + by('REQUEST_REFUSED'),
            inFlight: by('REQUESTING') + by('REQUEST_DISPATCHED'),
            lastDecisionAt: null,
          },
        });
      },
    },
    acceptances: {
      createIfAbsent: (a) => {
        const existing = [...world.acceptances.values()].find(
          (x) => x.commitmentId === a.commitmentId && x.deliveryCycle === a.deliveryCycle,
        );
        if (existing !== undefined)
          return Promise.resolve({ created: false, acceptance: existing });
        world.acceptances.set(a.id, a);
        return Promise.resolve({ created: true, acceptance: a });
      },
      getByCommitmentCycle: (c, n) =>
        Promise.resolve(
          [...world.acceptances.values()].find(
            (x) => x.commitmentId === c && x.deliveryCycle === n,
          ) ?? null,
        ),
      getByRequestKey: (k) =>
        Promise.resolve([...world.acceptances.values()].find((x) => x.jsmRequestKey === k) ?? null),
      update: (next, expected: AcceptanceState): Promise<CasResult> => {
        const cur = world.acceptances.get(next.id);
        if (cur === undefined) return Promise.resolve('NOT_FOUND');
        if (cur.state !== expected) return Promise.resolve('CONFLICT');
        world.acceptances.set(next.id, next);
        return Promise.resolve('OK');
      },
      // The claim path mirrors the SQL of ledger-repositories.ts statement by statement: each body
      // is synchronous, so each is atomic exactly as one conditional UPDATE is.
      readClaim: (id) => {
        const c = world.claims.get(id);
        return Promise.resolve(
          world.acceptances.has(id)
            ? { claimToken: null, claimExpiresAt: null, attemptCount: 0, requestMarker: null, ...c }
            : null,
        );
      },
      claim: (i) => {
        const a = world.acceptances.get(i.id);
        if (a === undefined || (a.state !== 'PENDING_REQUEST' && a.state !== 'REQUEST_FAILED'))
          return Promise.resolve('LOST');
        for (const [other, c] of world.claims)
          if (other !== i.id && c.requestMarker === i.marker)
            return Promise.resolve('MARKER_TAKEN');
        world.acceptances.set(i.id, { ...a, state: 'REQUESTING', updatedAt: i.at });
        world.claims.set(i.id, {
          claimToken: i.token,
          claimExpiresAt: i.leaseUntil,
          attemptCount: world.claims.get(i.id)?.attemptCount ?? 0,
          requestMarker: i.marker,
        });
        return Promise.resolve('CLAIMED');
      },
      fence: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (
          a?.state !== 'REQUESTING' ||
          c?.claimToken !== i.token ||
          c.claimExpiresAt === null ||
          !(c.claimExpiresAt > i.at)
        )
          return Promise.resolve(null);
        world.acceptances.set(i.id, { ...a, state: 'REQUEST_DISPATCHED', updatedAt: i.at });
        c.claimExpiresAt = i.leaseUntil;
        c.attemptCount += 1;
        return Promise.resolve(
          new DispatchTicket(i.id, i.token, c.requestMarker ?? '', c.attemptCount),
        );
      },
      recordCreated: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (world.behaviour.recordCreatedFails > 0) {
          world.behaviour.recordCreatedFails -= 1;
          return Promise.reject(new Error('tidb timeout'));
        }
        if (
          c?.claimToken !== i.token ||
          (a?.state !== 'REQUEST_DISPATCHED' && a?.state !== 'REQUEST_OUTCOME_UNKNOWN')
        )
          return Promise.resolve(false);
        if (
          [...world.acceptances.values()].some(
            (x) => x.id !== i.id && x.jsmRequestKey === i.request.requestKey,
          )
        )
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'REQUESTED',
          jsmRequestKey: i.request.requestKey,
          jsmRequestId: i.request.requestId,
          customerAccountId: i.request.reporterAccountId,
          lastErrorCode: null,
          updatedAt: i.at,
        });
        c.claimToken = null;
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      recordPreflightFailed: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (a?.state !== 'REQUESTING' || c?.claimToken !== i.token) return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'REQUEST_FAILED',
          lastErrorCode: i.code,
          updatedAt: i.at,
        });
        c.claimToken = null;
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      recordRefused: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (a?.state !== 'REQUEST_DISPATCHED' || c?.claimToken !== i.token)
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'REQUEST_REFUSED',
          lastErrorCode: i.code,
          updatedAt: i.at,
        });
        c.claimToken = null;
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      recordUnknown: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (a?.state !== 'REQUEST_DISPATCHED' || c?.claimToken !== i.token)
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'REQUEST_OUTCOME_UNKNOWN',
          lastErrorCode: i.code,
          updatedAt: i.at,
        });
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      expireDispatched: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (
          a?.state !== 'REQUEST_DISPATCHED' ||
          c?.claimToken !== i.tokenRead ||
          c.claimExpiresAt === null ||
          !(c.claimExpiresAt <= i.at)
        )
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'REQUEST_OUTCOME_UNKNOWN',
          lastErrorCode: 'LEASE_EXPIRED',
          updatedAt: i.at,
        });
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      expireRequesting: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (
          a?.state !== 'REQUESTING' ||
          c?.claimToken !== i.tokenRead ||
          c.claimExpiresAt === null ||
          !(c.claimExpiresAt <= i.at)
        )
          return Promise.resolve(false);
        world.acceptances.set(i.id, { ...a, state: 'PENDING_REQUEST', updatedAt: i.at });
        c.claimToken = null;
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      raiseNew: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (a?.state !== 'REQUEST_OUTCOME_UNKNOWN' || c?.requestMarker !== i.markerRead)
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'PENDING_REQUEST',
          lastErrorCode: null,
          updatedAt: i.at,
        });
        c.claimToken = null;
        c.claimExpiresAt = null;
        return Promise.resolve(true);
      },
      retryRefused: (i) => {
        const a = world.acceptances.get(i.id);
        if (
          a?.state !== 'REQUEST_REFUSED' ||
          world.claims.get(i.id)?.requestMarker !== i.markerRead
        )
          return Promise.resolve(false);
        world.acceptances.set(i.id, {
          ...a,
          state: 'PENDING_REQUEST',
          lastErrorCode: null,
          updatedAt: i.at,
        });
        return Promise.resolve(true);
      },
      takeReconcileGate: (i) => {
        const a = world.acceptances.get(i.id);
        const c = world.claims.get(i.id);
        if (a?.state !== 'REQUEST_OUTCOME_UNKNOWN' || c === undefined)
          return Promise.resolve(false);
        if (c.claimExpiresAt !== null && !(c.claimExpiresAt <= i.at)) return Promise.resolve(false);
        c.claimExpiresAt = i.until;
        return Promise.resolve(true);
      },
      listReconcilable: (at, limit) =>
        Promise.resolve(
          [...world.acceptances.values()]
            .filter((a) => {
              const c = world.claims.get(a.id);
              if (a.state === 'REQUESTING' || a.state === 'REQUEST_DISPATCHED')
                return c?.claimExpiresAt != null && c.claimExpiresAt <= at;
              if (a.state === 'REQUEST_OUTCOME_UNKNOWN')
                return c?.claimExpiresAt == null || c.claimExpiresAt <= at;
              return false;
            })
            .slice(0, limit),
        ),
    },
    settings: {
      get: (k) => Promise.resolve(world.settings.get(k) ?? null),
      getMany: (keys) =>
        Promise.resolve(
          new Map(
            keys
              .filter((k) => world.settings.has(k))
              .map((k) => [k, world.settings.get(k) ?? ''] as const),
          ),
        ),
      set: (k, v) => {
        if (world.behaviour.settingsWriteFails) return Promise.reject(new Error('tidb timeout'));
        world.settings.set(k, v);
        return Promise.resolve();
      },
      compareAndSet: (k, expected, next) => {
        const cur = world.settings.get(k) ?? null;
        if (cur !== expected) return Promise.resolve(false);
        world.settings.set(k, next);
        return Promise.resolve(true);
      },
      claimPendingAudit: (event) => {
        if (world.pendingSettingsAudit !== null) return Promise.resolve(false);
        world.pendingSettingsAudit = event;
        return Promise.resolve(true);
      },
      getPendingAudit: () => Promise.resolve(world.pendingSettingsAudit),
      clearPendingAudit: (auditId) => {
        if (world.pendingSettingsAudit?.id === auditId) world.pendingSettingsAudit = null;
        return Promise.resolve();
      },
    },
    releases: {
      list: (_who, projectKey) => {
        const r = world.behaviour.releases.get(projectKey);
        if (r === undefined) return Promise.resolve({ ok: false, reason: 'NOT_FOUND' });
        if (typeof r === 'string') return Promise.resolve({ ok: false, reason: r });
        return Promise.resolve({
          ok: true,
          versions: r,
          truncated: world.behaviour.releasesTruncated,
        });
      },
    },
    evidence: {
      read: (links) => {
        const e = world.behaviour.evidence;
        if (e === 'THROW') return Promise.reject(new Error('jira down'));
        return Promise.resolve(
          e ??
            links.map((l): IssueEvidence => ({
              read: 'FAILED',
              issueId: l.issueId,
              issueKey: l.issueKey,
              role: l.role,
            })),
        );
      },
    },
    facts: {
      read: async () => {
        const f = world.behaviour.facts;
        return typeof f === 'function' ? f() : f;
      },
    },
    issues: {
      resolve: (_who, key) => {
        const hit = world.behaviour.resolvable.get(key);
        if (hit === undefined) return Promise.resolve({ ok: false, reason: 'NOT_FOUND' });
        if (hit === 'PERMISSION_DENIED')
          return Promise.resolve({ ok: false, reason: 'PERMISSION_DENIED' });
        return Promise.resolve({ ok: true, ...hit });
      },
    },
    issueSearch: {
      discover: (who, jql, extraFields, limit) => {
        world.discoveryCalls.push({ who, jql, extraFields: [...extraFields], limit });
        const d = world.behaviour.discovery;
        if (typeof d === 'string') return Promise.resolve({ ok: false, reason: d });
        return Promise.resolve({ ok: true, issues: d.slice(0, limit), more: d.length > limit });
      },
      search: (_who, query) =>
        world.behaviour.searchFails
          ? Promise.resolve({ ok: false, reason: 'FETCH_FAILED' })
          : Promise.resolve({
              ok: true,
              issues: [...world.behaviour.resolvable.entries()]
                .filter(
                  ([key, hit]) =>
                    hit !== 'PERMISSION_DENIED' &&
                    key.toLowerCase().includes(query.trim().toLowerCase()),
                )
                .map(([key, hit]) => ({
                  issueId: (hit as { issueId: string }).issueId,
                  issueKey: key,
                  summary: `Summary of ${key}`,
                  issueType: 'Epic',
                  statusName: 'In Progress',
                  projectKey: key.split('-')[0] ?? '',
                  assigneeName: null,
                  dueDate: null,
                  fixVersions: [],
                  parentKey: null,
                })),
            }),
    },
    jsm: {
      listServiceDesks: () =>
        Promise.resolve({
          ok: true,
          serviceDesks: [{ id: '7', name: 'Customer Care', projectKey: 'CARE' }],
        }),
      listRequestTypes: () =>
        Promise.resolve({ ok: true, requestTypes: [{ id: '31', name: 'Confirm delivery' }] }),
    },
    projects: {
      list: () =>
        world.behaviour.searchFails
          ? Promise.resolve({ ok: false, reason: 'FETCH_FAILED' })
          : Promise.resolve({
              ok: true,
              projects: [
                ...new Set(
                  [...world.behaviour.resolvable.keys()].map((k) => k.split('-')[0] ?? ''),
                ),
              ].map((key) => ({ key, name: `${key} project` })),
            }),
    },
    notifier: {
      notifyOwner: (n) => {
        if (world.behaviour.notifierFails) return Promise.reject(new Error('jira down'));
        if (world.behaviour.notifierNotConnected)
          return Promise.resolve({ delivered: false, reason: 'NOT_CONNECTED' });
        if (world.behaviour.notifierReason !== null)
          return Promise.resolve({ delivered: false, reason: world.behaviour.notifierReason });
        // Reconciliation by marker, like the real adapter: a notification already "posted" is reused.
        const prior = world.sentNotifications.findIndex(
          (s) => s.notificationKey === n.notificationKey,
        );
        if (prior >= 0)
          return Promise.resolve({ delivered: true, commentId: `c-${String(prior + 1)}` });
        world.sentNotifications.push(n);
        return Promise.resolve({
          delivered: true,
          commentId: `c-${String(world.sentNotifications.length)}`,
        });
      },
    },
    issueProperties: {
      write: (issueId, value) => {
        if (world.behaviour.propertyWriteFails)
          return Promise.reject(new Error('property api down'));
        world.properties.set(issueId, value);
        return Promise.resolve();
      },
    },
    markers: () => {
      const forced = world.behaviour.markerQueue.shift();
      if (forced !== undefined) return forced;
      markerCounter += 1;
      return markerCounter.toString(16).toUpperCase().padStart(12, '0');
    },
    schema: { dispatchReady: () => Promise.resolve(world.behaviour.schemaReady) },
    acceptanceGateway: {
      preflight: async () => {
        if (world.behaviour.preflightHangs) return new Promise<never>(() => undefined);
        if (world.behaviour.preflightHold !== null) await world.behaviour.preflightHold;
        const missing = world.behaviour.preflightMissing;
        return missing === null ? { ok: true as const } : { ok: false as const, missing };
      },
      dispatch: async (ticket, input) => {
        world.gatewayCalls.push({
          commitmentId: input.commitmentId,
          deliveryCycle: input.deliveryCycle,
          marker: input.marker,
        });
        if (world.behaviour.gatewayFails) return { kind: 'UNKNOWN', code: 'NETWORK' };
        const plan = world.behaviour.dispatch({
          commitmentId: input.commitmentId,
          deliveryCycle: input.deliveryCycle,
        });
        const create = (): FakeJsmIssue => {
          const n = world.jsmIssues.length + 1;
          const issue: FakeJsmIssue = {
            key: `ACC-${String(n)}`,
            id: String(9000 + n),
            summary: `Please confirm delivery: ${input.title}${summarySuffix(ticket.marker, input.deliveryCycle)}`,
            reporter: world.behaviour.reporterAccountId,
            creatorIsApp: true,
            createdAt: world.clock.now(),
          };
          world.jsmIssues.push(issue);
          return issue;
        };
        switch (plan.kind) {
          case 'CREATE': {
            const i = create();
            return {
              kind: 'CREATED',
              requestKey: i.key,
              requestId: i.id,
              reporterAccountId: i.reporter,
            };
          }
          case 'HOLD': {
            await plan.release;
            const i = create();
            return {
              kind: 'CREATED',
              requestKey: i.key,
              requestId: i.id,
              reporterAccountId: i.reporter,
            };
          }
          case 'REFUSE':
            return { kind: 'REFUSED', status: plan.status, code: `HTTP_${String(plan.status)}` };
          case 'UNKNOWN_NOT_CREATED':
            return { kind: 'UNKNOWN', code: plan.code ?? 'HTTP_503' };
          case 'CREATE_THEN_UNKNOWN':
            create();
            return { kind: 'UNKNOWN', code: plan.code ?? 'HTTP_504' };
          case 'CREATE_THEN_HANG':
            create();
            return new Promise<CreateOutcome>(() => undefined);
          case 'HANG_BEFORE_SEND':
            return new Promise<CreateOutcome>(() => undefined);
        }
      },
      lookup: (input) => {
        world.lookupCalls.push(input);
        if (world.behaviour.lookupFails)
          return Promise.resolve({ kind: 'FAILED', code: 'HTTP_500' });
        if (world.behaviour.lookupBlind > 0) {
          world.behaviour.lookupBlind -= 1;
          return Promise.resolve({ kind: 'FOUND', candidates: [] });
        }
        const token = `KEPT-${input.marker}-C${String(input.deliveryCycle)}`;
        const found = world.jsmIssues
          .filter((i) => i.summary.includes(token))
          .map((i): RequestCandidate => ({
            requestKey: i.key,
            requestId: i.id,
            summary: i.summary,
            reporterAccountId: i.reporter,
            creatorIsApp: i.creatorIsApp,
            createdAt: i.createdAt,
          }));
        return Promise.resolve({
          kind: 'FOUND',
          candidates: [...found, ...world.behaviour.lookupExtra],
        });
      },
      readRequest: (key) => {
        const i = world.jsmIssues.find((x) => x.key === key);
        return Promise.resolve(
          i === undefined
            ? { kind: 'NOT_FOUND' }
            : {
                kind: 'FOUND',
                candidate: {
                  requestKey: i.key,
                  requestId: i.id,
                  summary: i.summary,
                  reporterAccountId: i.reporter,
                  creatorIsApp: i.creatorIsApp,
                  createdAt: i.createdAt,
                },
              },
        );
      },
    },
    queue: {
      enqueue: (id, reason) => {
        if (world.behaviour.queueFails) return Promise.reject(new Error('queue down'));
        world.queued.push({ id, reason });
        return Promise.resolve();
      },
      enqueueEvent: (fp) => {
        if (world.behaviour.enqueueEventFails) return Promise.reject(new Error('queue down'));
        world.eventQueue.push(fp);
        return Promise.resolve();
      },
    },
  };
  // Every claim-path call first yields to the scheduler (or dies there); its body stays atomic.
  const repo = deps.acceptances as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of [
    'claim',
    'fence',
    'recordCreated',
    'recordPreflightFailed',
    'recordRefused',
    'recordUnknown',
    'expireDispatched',
    'expireRequesting',
    'raiseNew',
    'retryRefused',
    'takeReconcileGate',
  ]) {
    const original = repo[name];
    if (original === undefined) throw new Error(`fixture: no ${name}`);
    repo[name] = async (...args: unknown[]) => {
      await world.behaviour.jitter?.();
      return original.apply(repo, args);
    };
  }
  world.deps = deps;
  return world;
}

export type { EvaluationStatus };

/** Directly edit stored state, to arrange a scenario without going through the use cases. */
export function patchCommitment(world: FakeWorld, id: string, patch: Partial<Commitment>): void {
  const current = world.commitments.get(id);
  if (current === undefined) throw new Error(`fixture: no commitment ${id}`);
  world.commitments.set(id, { ...current, ...patch });
}
