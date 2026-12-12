/**
 * In-memory implementations of the application ports, for tests only. They reproduce the
 * semantics the SQL adapters must provide (compare-and-set, unique keys, idempotent appends), so
 * the same behaviour is asserted here and — once a real Forge SQL site exists — by the adapter
 * contract tests. Production code must never import from tests/.
 */
import type { AuditEvent } from '../../src/domain/audit/audit-event';
import type { Commitment } from '../../src/domain/commitments/commitment.entity';
import type { DeliveryFacts, EvaluationStatus } from '../../src/domain/forecast/forecast.types';
import type { DateOnly, IsoInstant } from '../../src/domain/shared/dates';
import type {
  Acceptance,
  AcceptanceState,
  CasResult,
  ClaimResult,
  CommitmentFilter,
  CommitmentWriteResult,
  CommitmentLink,
  Deps,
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
    { state: 'PENDING' | 'SENT' | 'FAILED'; attempts: number; leaseUntil: number }
  >;
  acceptances: Map<string, Acceptance>;
  settings: Map<string, string>;
  pendingSettingsAudit: AuditEvent | null;
  sentNotifications: OwnerNotification[];
  properties: Map<string, KeptIssueProperty | null>;
  queued: { id: string; reason: string }[];
  gatewayCalls: { commitmentId: string; deliveryCycle: number }[];
  logs: { level: string; event: string; fields: Record<string, unknown> }[];
  /** Mutable knobs the tests flip to simulate platform behaviour. */
  behaviour: {
    facts: DeliveryFacts | (() => DeliveryFacts | Promise<DeliveryFacts>);
    notifierFails: boolean;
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
    notifications: new Map<
      string,
      { state: 'PENDING' | 'SENT' | 'FAILED'; attempts: number; leaseUntil: number }
    >(),
    acceptances: new Map<string, Acceptance>(),
    settings: new Map<string, string>(),
    pendingSettingsAudit: null,
    sentNotifications: [] as OwnerNotification[],
    properties: new Map<string, KeptIssueProperty | null>(),
    queued: [] as { id: string; reason: string }[],
    gatewayCalls: [] as { commitmentId: string; deliveryCycle: number }[],
    logs: [] as { level: string; event: string; fields: Record<string, unknown> }[],
    behaviour: {
      facts: {
        outcome: 'UNAVAILABLE',
        fetchedAt: clock.now(),
        reason: 'FETCH_FAILED',
        detail: 'unset',
      } as DeliveryFacts | (() => DeliveryFacts | Promise<DeliveryFacts>),
      notifierFails: false,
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
            (filter.customerKey === undefined || c.customerKey === filter.customerKey) &&
            (filter.includeSynthetic !== false || !c.isSynthetic),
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
      claim: (key, now, opts): Promise<ClaimResult> => {
        const k = nk(key);
        const nowMs = Date.parse(now);
        const cur = world.notifications.get(k);
        if (cur === undefined) {
          world.notifications.set(k, {
            state: 'PENDING',
            attempts: 1,
            leaseUntil: nowMs + opts.leaseSeconds * 1000,
          });
          return Promise.resolve('CLAIMED');
        }
        if (cur.state === 'SENT') return Promise.resolve('ALREADY_SENT');
        if (cur.state === 'PENDING' && cur.leaseUntil > nowMs)
          return Promise.resolve('IN_PROGRESS');
        if (cur.attempts >= opts.maxAttempts) return Promise.resolve('EXHAUSTED');
        world.notifications.set(k, {
          state: 'PENDING',
          attempts: cur.attempts + 1,
          leaseUntil: nowMs + opts.leaseSeconds * 1000,
        });
        return Promise.resolve('CLAIMED');
      },
      markSent: (key) => {
        const cur = world.notifications.get(nk(key));
        if (cur !== undefined) cur.state = 'SENT';
        return Promise.resolve();
      },
      markFailed: (key) => {
        const cur = world.notifications.get(nk(key));
        if (cur !== undefined) cur.state = 'FAILED';
        return Promise.resolve();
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
      set: (k, v) => {
        if (world.behaviour.settingsWriteFails) return Promise.reject(new Error('tidb timeout'));
        world.settings.set(k, v);
        return Promise.resolve();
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
                })),
            }),
    },
    notifier: {
      notifyOwner: (n) => {
        if (world.behaviour.notifierFails) return Promise.reject(new Error('jira down'));
        if (world.behaviour.notifierNotConnected)
          return Promise.resolve({ delivered: false, reason: 'NOT_CONNECTED' });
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
