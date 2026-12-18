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
import type {
  ReleaseVersion,
  Acceptance,
  AcceptanceState,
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

export interface FakeWorld {
  deps: Deps;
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
  gatewayCalls: { commitmentId: string; deliveryCycle: number }[];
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
  const world = {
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
    gatewayCalls: [] as { commitmentId: string; deliveryCycle: number }[],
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
    acceptanceGateway: {
      createRequest: (input) => {
        if (world.behaviour.gatewayFails) return Promise.reject(new Error('jsm down'));
        world.gatewayCalls.push({
          commitmentId: input.commitmentId,
          deliveryCycle: input.deliveryCycle,
        });
        const n = world.gatewayCalls.length;
        return Promise.resolve({
          requestKey: `ACC-${String(n)}`,
          requestId: String(9000 + n),
          reporterAccountId: world.behaviour.reporterAccountId,
        });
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
