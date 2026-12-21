import type { AuditEvent } from '../domain/audit/audit-event';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import type { DeliveryFacts, EvaluationStatus, LinkRole } from '../domain/forecast/forecast.types';
import type { IssueEvidence } from '../domain/forecast/evidence-quality';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import type { IdGenerator } from '../domain/shared/ids';
import type { NotConfigured } from './acceptance-config';
import type { DispatchTicket } from './dispatch-ticket';

/**
 * Ports: everything the application layer needs from the outside world. Forge SQL, Jira, JSM and
 * the queue implement these in `infrastructure/`; tests use in-memory fakes. Compare-and-set
 * results (not locks) are the concurrency primitive: a lost race returns CONFLICT, never overwrites.
 */
export type CasResult = 'OK' | 'CONFLICT' | 'NOT_FOUND';
/** `AUDIT_PENDING`: the row still holds an unsettled audit event; settle it, then retry (ADR 0006). */
export type CommitmentWriteResult = CasResult | 'AUDIT_PENDING';
export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface Clock {
  now(): IsoInstant;
  /** Calendar day in the installation time zone. */
  today(): DateOnly;
}

/** Structured logger. Callers must pass only safe, non-sensitive fields (never ARR, text, emails). */
export interface Logger {
  info(event: string, fields: LogFields): void;
  warn(event: string, fields: LogFields): void;
  error(event: string, fields: LogFields): void;
}

export interface Authorizer {
  /** True when the account belongs to the configured Commitment Editors group. Fails closed. */
  isEditor(accountId: string): Promise<boolean>;
  /** True when the account holds the Jira "Administer Jira" global permission. */
  isJiraAdmin(accountId: string): Promise<boolean>;
}

export interface CommitmentLink {
  readonly commitmentId: string;
  readonly issueId: string;
  readonly issueKey: string;
  readonly role: LinkRole;
  readonly createdAt: IsoInstant;
  readonly createdBy: string;
  readonly removedAt: IsoInstant | null;
  readonly removedBy: string | null;
}

export interface CommitmentFilter {
  readonly lifecycle?: readonly LifecycleState[];
  readonly riskStatus?: readonly EvaluationStatus[];
  readonly ownerAccountId?: string;
  readonly customerKey?: string;
  readonly dueFrom?: DateOnly;
  readonly dueTo?: DateOnly;
}

export type SortKey = 'dueDate' | 'customerName' | 'riskStatus' | 'updatedAt';

export interface PageRequest {
  readonly limit: number;
  readonly offset: number;
  readonly sortBy: SortKey;
  readonly direction: 'asc' | 'desc';
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface PendingAudit {
  readonly commitmentId: string;
  readonly event: AuditEvent;
}

export interface CommitmentRepository {
  /**
   * Inserts the commitment AND stores `audit` in its `pending_audit` column in one statement, so
   * the row cannot exist without its audit event. Throws `PersistenceError('DUPLICATE')` on an
   * existing id.
   */
  insert(commitment: Commitment, audit: AuditEvent): Promise<void>;
  getById(id: string): Promise<Commitment | null>;
  /**
   * Writes `next` and stores `audit` in the same single-row statement, only if the stored
   * row_version equals `expectedRowVersion` and no earlier audit event is still pending.
   */
  update(
    next: Commitment,
    expectedRowVersion: number,
    audit: AuditEvent,
  ): Promise<CommitmentWriteResult>;
  /** Cache write by the evaluation use case only; does not bump row_version or touch the outbox. */
  setRiskStatus(id: string, expected: EvaluationStatus, next: EvaluationStatus): Promise<CasResult>;
  /** The unsettled audit event of one commitment, if any. */
  getPendingAudit(id: string): Promise<AuditEvent | null>;
  /** Unsettled audit events across commitments, oldest first, for the daily repair sweep. */
  listPendingAudits(limit: number): Promise<readonly PendingAudit[]>;
  /** Clears the outbox only if it still holds `auditId` (so a newer event is never erased). */
  settlePendingAudit(id: string, auditId: string): Promise<void>;
  list(filter: CommitmentFilter, page: PageRequest): Promise<Page<Commitment>>;
  /** Keyset pagination over open commitments for the daily sweep. */
  listOpen(afterId: string | null, limit: number): Promise<readonly Commitment[]>;
  /** Every commitment holding this C-### reference. */
  listByReference(reference: string): Promise<readonly Commitment[]>;
}

export interface LinkRepository {
  /** Idempotent: re-adding an active link is a no-op returning the existing row. */
  add(link: CommitmentLink): Promise<CommitmentLink>;
  /** Soft removal. Returns false if there was no active link. */
  remove(commitmentId: string, issueId: string, by: string, at: IsoInstant): Promise<boolean>;
  listActive(commitmentId: string): Promise<readonly CommitmentLink[]>;
  commitmentIdsForIssue(issueId: string): Promise<readonly string[]>;
}

export interface StoredEvaluation {
  readonly id: string;
  readonly commitmentId: string;
  readonly computedAt: IsoInstant;
  readonly forecastP50: DateOnly | null;
  readonly forecastP85: DateOnly | null;
  readonly forecastDate: DateOnly | null;
  readonly slackDays: number | null;
  readonly status: EvaluationStatus;
  readonly method: string;
  readonly inputsHash: string;
  readonly errorCode: string | null;
  readonly errorDetail: string | null;
  readonly snapshotJson: string;
}

export interface EvaluationRepository {
  /** Idempotent on `id` (deterministic from commitment + inputs hash). */
  append(evaluation: StoredEvaluation): Promise<void>;
  latest(commitmentId: string): Promise<StoredEvaluation | null>;
  /** The most recent `limit` evaluations of one commitment, newest first. */
  history(commitmentId: string, limit: number): Promise<readonly StoredEvaluation[]>;
  latestFor(commitmentIds: readonly string[]): Promise<ReadonlyMap<string, StoredEvaluation>>;
}

export interface AuditRepository {
  /**
   * Append-only. There is deliberately no update or delete. Idempotent on `id`: re-appending an
   * existing id is a no-op (INSERT IGNORE), which makes replayed events safe.
   */
  append(event: AuditEvent): Promise<void>;
  /** The most recent `limit` events of one commitment, oldest first. */
  listByCommitment(commitmentId: string, limit: number): Promise<readonly AuditEvent[]>;
}

export interface NotificationKey {
  readonly commitmentId: string;
  readonly fromStatus: EvaluationStatus;
  readonly toStatus: EvaluationStatus;
  readonly onDate: DateOnly;
}

/** CLAIMED: this worker must send. ALREADY_SENT / IN_PROGRESS: another delivery owns it. */
export type ClaimResult = 'CLAIMED' | 'ALREADY_SENT' | 'IN_PROGRESS' | 'EXHAUSTED';

export interface ClaimOptions {
  readonly leaseSeconds: number;
  readonly maxAttempts: number;
}

export interface RecoverableNotification {
  readonly key: NotificationKey;
  /** The serialised `OwnerNotification` stored when the transition was claimed. */
  readonly payload: string;
}

export interface NotificationLedger {
  /**
   * Atomically inserts a PENDING row (keeping `payload` with it), or reclaims a FAILED /
   * expired-lease one. The stored payload is what a repair delivers, so it is written once.
   */
  claim(
    key: NotificationKey,
    now: IsoInstant,
    options: ClaimOptions,
    payload: string,
  ): Promise<ClaimResult>;
  markSent(key: NotificationKey, commentId: string | null, now: IsoInstant): Promise<void>;
  markFailed(key: NotificationKey, now: IsoInstant): Promise<void>;
  /** Stops all retries for a notification that can never succeed (e.g. an invalid owner). */
  markAbandoned(key: NotificationKey, now: IsoInstant): Promise<void>;
  /** Unsent notifications whose lease expired and that still have attempts left. */
  listRecoverable(
    now: IsoInstant,
    options: ClaimOptions,
    limit: number,
  ): Promise<readonly RecoverableNotification[]>;
}

/**
 * `AWAITING_REDELIVERY` is the gap hold (ADR 0022): the cycle's acceptance row exists but no request
 * may be raised until the work is delivered again. `ensureAcceptanceRequested` returns any state other
 * than PENDING_REQUEST / REQUEST_FAILED untouched, so a held cycle can never create a request.
 */
export type AcceptanceState =
  | 'PENDING_REQUEST'
  | 'REQUESTED'
  | 'CONFIRMED'
  | 'GAP_REPORTED'
  | 'REQUEST_FAILED'
  | 'AWAITING_REDELIVERY'
  /** ADR 0023: a worker holds the claim; nothing has been sent. */
  | 'REQUESTING'
  /** ADR 0023: the fence passed and the create may have left. Never re-sent automatically. */
  | 'REQUEST_DISPATCHED'
  /** ADR 0023: JSM refused after dispatch (allow-listed class). Not created; an Editor retries. */
  | 'REQUEST_REFUSED'
  /** ADR 0023: the result is ambiguous. Looked up, never re-sent; an Editor resolves what a lookup cannot. */
  | 'REQUEST_OUTCOME_UNKNOWN';

/** Every acceptance state, one list for the SQL row reader and the activity counts. */
export const ACCEPTANCE_STATE_LIST: readonly AcceptanceState[] = [
  'PENDING_REQUEST',
  'REQUESTED',
  'CONFIRMED',
  'GAP_REPORTED',
  'REQUEST_FAILED',
  'AWAITING_REDELIVERY',
  'REQUESTING',
  'REQUEST_DISPATCHED',
  'REQUEST_REFUSED',
  'REQUEST_OUTCOME_UNKNOWN',
];

/**
 * A request may exist, or is about to. Delivery is never revoked and no new request is raised while a
 * row is in one of these (ADR 0023).
 */
export const IN_FLIGHT_STATES: readonly AcceptanceState[] = [
  'REQUESTING',
  'REQUEST_DISPATCHED',
  'REQUEST_OUTCOME_UNKNOWN',
  'REQUEST_REFUSED',
];

/** The claim columns of an acceptance row (v014 to v017). Read only on the claim path. */
export interface AcceptanceClaim {
  readonly claimToken: string | null;
  readonly claimExpiresAt: IsoInstant | null;
  readonly attemptCount: number;
  readonly requestMarker: string | null;
}

export type AcceptanceClaimResult = 'CLAIMED' | 'LOST' | 'MARKER_TAKEN';

export interface CreatedRequest {
  readonly requestKey: string;
  readonly requestId: string;
  readonly reporterAccountId: string;
}

export interface Acceptance {
  readonly id: string;
  readonly commitmentId: string;
  readonly deliveryCycle: number;
  readonly jsmRequestKey: string | null;
  readonly jsmRequestId: string | null;
  /** Reporter of the JSM request, read back from JSM. The only identity allowed to decide. */
  readonly customerAccountId: string | null;
  readonly state: AcceptanceState;
  readonly decidedBy: string | null;
  readonly decidedAt: IsoInstant | null;
  readonly note: string | null;
  readonly lastErrorCode: string | null;
  readonly createdAt: IsoInstant;
  readonly updatedAt: IsoInstant;
}

export interface AcceptanceRepository {
  /** Unique on (commitment, delivery cycle): returns the existing row when it already exists. */
  createIfAbsent(acceptance: Acceptance): Promise<{ created: boolean; acceptance: Acceptance }>;
  getByCommitmentCycle(commitmentId: string, cycle: number): Promise<Acceptance | null>;
  getByRequestKey(requestKey: string): Promise<Acceptance | null>;
  /** Writes `next` only if the stored state equals `expectedState`. */
  update(next: Acceptance, expectedState: AcceptanceState): Promise<CasResult>;

  // ---- ADR 0023: the claim path. Every method below is ONE conditional UPDATE; `true` means exactly
  //      one row changed, `false` means nothing did and the caller must not act. None of them can
  //      match an AWAITING_REDELIVERY row (invariant I4). ----
  readClaim(id: string): Promise<AcceptanceClaim | null>;
  /** PENDING_REQUEST or REQUEST_FAILED to REQUESTING with a fresh token and marker. */
  claim(input: {
    readonly id: string;
    readonly token: string;
    readonly marker: string;
    readonly at: IsoInstant;
    readonly leaseUntil: IsoInstant;
  }): Promise<AcceptanceClaimResult>;
  /** REQUESTING to REQUEST_DISPATCHED for the token holder whose lease is valid; counts the attempt. */
  fence(input: {
    readonly id: string;
    readonly token: string;
    readonly at: IsoInstant;
    readonly leaseUntil: IsoInstant;
  }): Promise<DispatchTicket | null>;
  /** The request is known (created or adopted): from REQUEST_DISPATCHED or REQUEST_OUTCOME_UNKNOWN, by token. */
  recordCreated(input: {
    readonly id: string;
    readonly token: string;
    readonly request: CreatedRequest;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Settings incomplete before the fence: REQUESTING to REQUEST_FAILED. No JSM call was made. */
  recordPreflightFailed(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Refused after dispatch: REQUEST_DISPATCHED to REQUEST_REFUSED. */
  recordRefused(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Ambiguous result: REQUEST_DISPATCHED to REQUEST_OUTCOME_UNKNOWN, by the owner. */
  recordUnknown(input: {
    readonly id: string;
    readonly token: string;
    readonly code: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Reaper: an expired REQUEST_DISPATCHED to REQUEST_OUTCOME_UNKNOWN (token as read). */
  expireDispatched(input: {
    readonly id: string;
    readonly tokenRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Reaper: an expired REQUESTING (nothing was sent) back to PENDING_REQUEST (token as read). */
  expireRequesting(input: {
    readonly id: string;
    readonly tokenRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /**
   * Editor: REQUEST_OUTCOME_UNKNOWN to PENDING_REQUEST. `markerRead` is the marker of the attempt the
   * Editor's checks were made against: a decision made on attempt N can never apply to attempt N+1.
   */
  raiseNew(input: {
    readonly id: string;
    readonly markerRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** Editor: REQUEST_REFUSED to PENDING_REQUEST, for the attempt (marker) the Editor saw. */
  retryRefused(input: {
    readonly id: string;
    readonly markerRead: string;
    readonly at: IsoInstant;
  }): Promise<boolean>;
  /** The one worker that moves the throttle past `at` runs the lookup (REQUEST_OUTCOME_UNKNOWN only). */
  takeReconcileGate(input: {
    readonly id: string;
    readonly at: IsoInstant;
    readonly until: IsoInstant;
  }): Promise<boolean>;
  /** Rows whose lease has run out or whose outcome is unknown and due for a lookup (sweep). */
  listReconcilable(at: IsoInstant, limit: number): Promise<readonly Acceptance[]>;
}

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  /** Several keys in one read; keys that are not stored are absent from the map. */
  getMany(keys: readonly string[]): Promise<ReadonlyMap<string, string>>;
  set(key: string, value: string, actor: string, at: IsoInstant): Promise<void>;
  /**
   * Single-statement compare-and-set: writes `next` only if the stored value is still `expected`
   * (`null` = the key must not exist yet). Used for counters such as the C-### reference sequence.
   */
  compareAndSet(
    key: string,
    expected: string | null,
    next: string,
    actor: string,
    at: IsoInstant,
  ): Promise<boolean>;
  /**
   * The single settings outbox slot (ADR 0007). Claimed with the event BEFORE the settings are
   * written, so the event is a redo log. False when the slot is already taken.
   */
  claimPendingAudit(event: AuditEvent): Promise<boolean>;
  getPendingAudit(): Promise<AuditEvent | null>;
  /** Clears the slot only if it still holds `auditId`. */
  clearPendingAudit(auditId: string): Promise<void>;
}

/** Reads current Jira facts. Implementations return UNAVAILABLE facts for expected failures. */
export interface DeliveryFactsProvider {
  read(links: readonly CommitmentLink[]): Promise<DeliveryFacts>;
}

/**
 * Reads the Jira fields behind the evidence-quality checks (assignee, last update, resolution, fix
 * version release state). Strictly read-only, and separate from `DeliveryFactsProvider` so that
 * what it reads can never change a forecast or its input hash. Never throws for an expected failure.
 */
export interface IssueEvidenceReader {
  read(links: readonly CommitmentLink[]): Promise<readonly IssueEvidence[]>;
}

/** One Jira version (release) of a project, as the calling user may see it. */
export interface ReleaseVersion {
  readonly id: string;
  readonly name: string;
  readonly released: boolean;
  readonly archived: boolean;
  /** Date-only release date; null when the version has none. */
  readonly releaseDate: DateOnly | null;
}

/** Lists a project's versions *as the calling user*, so Jira's permissions decide what is visible. */
export interface ReleaseDirectory {
  list(
    asAccountId: string,
    projectKey: string,
  ): Promise<
    | {
        readonly ok: true;
        readonly versions: readonly ReleaseVersion[];
        readonly truncated: boolean;
      }
    | {
        readonly ok: false;
        readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
      }
  >;
}

export interface IssueDirectory {
  /** Resolves a key *as the calling user*, so Jira permissions decide what may be linked. */
  resolve(
    asAccountId: string,
    issueKey: string,
  ): Promise<
    | { readonly ok: true; readonly issueId: string; readonly issueKey: string }
    | { readonly ok: false; readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'FETCH_FAILED' }
  >;
}

export interface IssueSummary {
  readonly issueId: string;
  readonly issueKey: string;
  readonly summary: string;
  readonly issueType: string;
  readonly statusName: string;
  readonly projectKey: string;
  /** Display name of the assignee as Jira shows it to the searching user; null when unassigned. */
  readonly assigneeName: string | null;
  /** Jira due date (date only), when set. */
  readonly dueDate: string | null;
  /** Fix versions with their release dates (date only), when set. */
  readonly fixVersions: readonly { readonly name: string; readonly releaseDate: string | null }[];
  /** The parent issue key (for example an epic), when there is one. */
  readonly parentKey: string | null;
}

export interface ProjectSummary {
  readonly key: string;
  readonly name: string;
}

/** Lists the Jira projects the *calling user* may browse; Jira's own permissions decide. */
export interface ProjectDirectory {
  list(
    asAccountId: string,
    query: string,
    limit: number,
  ): Promise<
    | { readonly ok: true; readonly projects: readonly ProjectSummary[] }
    | {
        readonly ok: false;
        readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
      }
  >;
}

/** Searches Jira *as the calling user* so only issues that user may see are offered for linking. */
/** An issue found by the discovery rules, with only the extra fields the rules asked for. */
export interface DiscoveredIssue extends IssueSummary {
  readonly labels: readonly string[];
  /** Last update in Jira (an instant), when reported. */
  readonly updatedAt: string | null;
  /** Raw values of the requested custom fields, keyed by field id. Interpreted by the caller. */
  readonly extra: Readonly<Record<string, unknown>>;
}

export type DiscoverySearchResult =
  | {
      readonly ok: true;
      readonly issues: readonly DiscoveredIssue[];
      /** Jira has more matches than were returned. */
      readonly more: boolean;
    }
  | {
      readonly ok: false;
      /** INVALID_QUERY: Jira rejected the JQL (a bad rule or an unknown field). */
      readonly reason: 'INVALID_QUERY' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
    };

export interface IssueSearch {
  /**
   * Runs discovery JQL AS THE INVOKING USER, so Jira's own permissions decide what is seen. Refuses
   * to answer for any other account.
   */
  discover(
    asAccountId: string,
    jql: string,
    extraFields: readonly string[],
    limit: number,
  ): Promise<DiscoverySearchResult>;
  search(
    asAccountId: string,
    query: string,
    limit: number,
    /** Restrict to one project (validated key), or null for every project the user can browse. */
    projectKey?: string | null,
  ): Promise<
    | { readonly ok: true; readonly issues: readonly IssueSummary[] }
    | {
        readonly ok: false;
        readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
      }
  >;
}

export interface OwnerNotification {
  /** Deterministic idempotency key of this transition; also the marker found by reconciliation. */
  readonly notificationKey: string;
  readonly kind: 'WORSENED' | 'RECOVERED';
  readonly customerName: string;
  /** The C-### handle shown in the ledger (K-XXXXXXXX only for rows without one), never an ARR value. */
  readonly reference: string;
  readonly commitmentId: string;
  readonly ownerAccountId: string;
  /** Issue to comment on; null when the commitment has no linked work (e.g. UNPLANNED). */
  readonly issueKey: string | null;
  readonly title: string;
  readonly fromStatus: EvaluationStatus;
  readonly toStatus: EvaluationStatus;
  readonly explanation: string;
  readonly nextAction: string;
  readonly forecastDate: DateOnly | null;
  readonly dueDate: DateOnly;
}

export type NotifyResult =
  | { readonly delivered: true; readonly commentId: string | null }
  /** Nothing was sent; never reported as success. NOT_CONNECTED/NO_TARGET are retried or audited, INVALID_OWNER never retried. */
  | {
      readonly delivered: false;
      readonly reason: 'NOT_CONNECTED' | 'INVALID_OWNER' | 'NO_TARGET';
    };

export interface OwnerNotifier {
  /** Posts an in-Jira comment that @mentions the owner. Must not include ARR. */
  notifyOwner(notification: OwnerNotification): Promise<NotifyResult>;
}

/** Minimal derived entity property (`kept-commitments`): only what JQL needs, never ARR. */
export interface KeptIssueProperty {
  readonly activeCount: number;
  readonly earliestDueDate: DateOnly | null;
  readonly worstStatus: EvaluationStatus | null;
}

export interface IssuePropertyWriter {
  /** `null` clears the property. Must be idempotent. */
  write(issueId: string, value: KeptIssueProperty | null): Promise<void>;
}

export interface AcceptanceRequestInput {
  readonly commitmentId: string;
  readonly deliveryCycle: number;
  readonly title: string;
  readonly dueDate: DateOnly;
  readonly deliveredOn: DateOnly | null;
  readonly customerKey: string;
}

export interface ServiceDeskSummary {
  readonly id: string;
  readonly name: string;
  readonly projectKey: string;
}

export interface RequestTypeSummary {
  readonly id: string;
  readonly name: string;
}

type JsmFailure = 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';

/** Lists JSM service desks and request types *as the calling administrator*. */
export interface JsmDirectory {
  listServiceDesks(
    asAccountId: string,
  ): Promise<
    | { readonly ok: true; readonly serviceDesks: readonly ServiceDeskSummary[] }
    | { readonly ok: false; readonly reason: JsmFailure }
  >;
  listRequestTypes(
    asAccountId: string,
    serviceDeskId: string,
  ): Promise<
    | { readonly ok: true; readonly requestTypes: readonly RequestTypeSummary[] }
    | { readonly ok: false; readonly reason: JsmFailure }
  >;
}

/** What the create call returned, classified by an allow-list (ADR 0023): anything else is UNKNOWN. */
export type CreateOutcome =
  | ({ readonly kind: 'CREATED' } & CreatedRequest)
  | { readonly kind: 'REFUSED'; readonly status: number; readonly code: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string };

/** A request as Jira reports it, before the strict adoption predicate is applied. */
export interface RequestCandidate {
  readonly requestKey: string;
  readonly requestId: string;
  readonly summary: string;
  readonly reporterAccountId: string | null;
  /** The creator is a Forge app (Kept raised it), not a person. */
  readonly creatorIsApp: boolean;
  readonly createdAt: IsoInstant | null;
}

export type LookupOutcome =
  | { readonly kind: 'FOUND'; readonly candidates: readonly RequestCandidate[] }
  | { readonly kind: 'FAILED'; readonly code: string };

export type ReadRequestOutcome =
  | { readonly kind: 'FOUND'; readonly candidate: RequestCandidate }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'FAILED'; readonly code: string };

export interface AcceptanceGateway {
  /** Are the JSM settings complete for this customer? No HTTP call, so no request can exist yet. */
  preflight(input: {
    readonly customerKey: string;
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly missing: NotConfigured }>;
  /**
   * Sends the one create. Needs a ticket from the fence, so only the winner of the claim can reach
   * it. Never throws for an HTTP or network outcome: it classifies. Not idempotent and not retried,
   * except an in-call re-send after HTTP 429 (a request rejected before it was processed).
   */
  dispatch(
    ticket: DispatchTicket,
    input: AcceptanceRequestInput & { readonly marker: string },
  ): Promise<CreateOutcome>;
  /** JQL lookup of requests carrying this marker. Search is an index: an empty answer proves nothing. */
  lookup(input: {
    readonly marker: string;
    readonly deliveryCycle: number;
  }): Promise<LookupOutcome>;
  /** One request by key, to verify an Editor's link. */
  readRequest(requestKey: string): Promise<ReadRequestOutcome>;
}

/** Twelve uppercase hexadecimal characters from a cryptographically secure source. */
export type MarkerSource = () => string;

/**
 * Whether the schema the dispatch path needs is fully applied (ADR 0023, v014 to v018). v018 (the
 * unique marker index) is mandatory: while this is false nothing is claimed or sent, and there is no
 * application-only fallback.
 */
export interface SchemaReadiness {
  dispatchReady(): Promise<boolean>;
}

export interface RecomputeQueue {
  /** Best-effort recompute of one commitment (after a ledger change). Throws on failure. */
  enqueue(commitmentId: string, reason: string): Promise<void>;
  /** Hands an inbox event to the worker. Throws on any failure: callers must never swallow it. */
  enqueueEvent(fingerprint: string): Promise<void>;
}

export type InboxState =
  'PENDING' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'RETRY_PENDING' | 'FAILED_PERMANENT';

export interface InboxRecord {
  readonly fingerprint: string;
  readonly eventType: string;
  readonly state: InboxState;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly eventAt: IsoInstant | null;
  readonly receivedAt: IsoInstant;
  readonly queuedAt: IsoInstant | null;
  readonly startedAt: IsoInstant | null;
  readonly updatedAt: IsoInstant;
  /** Normalised event JSON (identifiers and changed-field names only). */
  readonly payload: string;
}

export interface NewInboxEvent {
  readonly fingerprint: string;
  readonly eventType: string;
  readonly eventAt: IsoInstant | null;
  readonly receivedAt: IsoInstant;
  readonly payload: string;
}

/** Durable record of every relevant Jira event, so no accepted event is lost between steps. */
export interface EventInbox {
  /** INSERT IGNORE on the fingerprint: `NEW` for the first delivery, `EXISTS` for any repeat. */
  register(event: NewInboxEvent): Promise<'NEW' | 'EXISTS'>;
  get(fingerprint: string): Promise<InboxRecord | null>;
  markQueued(fingerprint: string, at: IsoInstant): Promise<void>;
  /** Compare-and-set into PROCESSING (counting the attempt); false if another worker holds it. */
  claimProcessing(fingerprint: string, at: IsoInstant, leaseSeconds: number): Promise<boolean>;
  markCompleted(fingerprint: string, at: IsoInstant, timings: string): Promise<void>;
  markRetry(fingerprint: string, at: IsoInstant, errorCode: string): Promise<void>;
  markFailed(fingerprint: string, at: IsoInstant, errorCode: string): Promise<void>;
  /** PENDING/QUEUED/RETRY_PENDING/PROCESSING rows untouched for `olderThanSeconds`. */
  listStalled(
    now: IsoInstant,
    olderThanSeconds: number,
    limit: number,
  ): Promise<readonly InboxRecord[]>;
  /** Deletes COMPLETED/FAILED rows older than the retention window; returns how many. */
  purge(before: IsoInstant, limit: number): Promise<number>;
}

/** Issues whose derived property may be out of date (ADR 0009). */
export interface PropertySyncQueue {
  markDirty(issueId: string, at: IsoInstant): Promise<void>;
  listDirty(limit: number): Promise<readonly { issueId: string; dirtyAt: IsoInstant }[]>;
  /** Clears only if the row still carries `dirtyAt`: a newer dirtying keeps it. */
  clear(issueId: string, dirtyAt: IsoInstant): Promise<void>;
  recordFailure(issueId: string, errorCode: string): Promise<void>;
}

/** Jira lookups the event worker needs beyond delivery facts. Read-only, as the app. */
export interface EventResolver {
  /** The parent (epic) id of an issue; `null` when it has none. */
  parentOf(issueId: string): Promise<
    | { readonly ok: true; readonly parentId: string | null }
    | {
        readonly ok: false;
        readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
      }
  >;
  /** Issue ids (and their parents' ids) that carry the given fix version. */
  issuesWithVersion(versionId: string): Promise<
    | { readonly ok: true; readonly issueIds: readonly string[]; readonly truncated: boolean }
    | {
        readonly ok: false;
        readonly reason: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'FETCH_FAILED';
      }
  >;
}

export interface Deps {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly authorizer: Authorizer;
  readonly commitments: CommitmentRepository;
  readonly links: LinkRepository;
  readonly evaluations: EvaluationRepository;
  readonly audit: AuditRepository;
  readonly notifications: NotificationLedger;
  readonly acceptances: AcceptanceRepository;
  readonly settings: SettingsRepository;
  readonly facts: DeliveryFactsProvider;
  readonly evidence: IssueEvidenceReader;
  readonly releases: ReleaseDirectory;
  readonly issues: IssueDirectory;
  readonly issueSearch: IssueSearch;
  readonly projects: ProjectDirectory;
  readonly jsm: JsmDirectory;
  readonly notifier: OwnerNotifier;
  readonly issueProperties: IssuePropertyWriter;
  readonly acceptanceGateway: AcceptanceGateway;
  readonly markers: MarkerSource;
  readonly schema: SchemaReadiness;
  readonly queue: RecomputeQueue;
  readonly inbox: EventInbox;
  readonly propertySync: PropertySyncQueue;
  readonly eventResolver: EventResolver;
  readonly automation: AutomationActivityReader;
}

/** Counts of stored Jira events by type and processing state (never their content). */
export interface EventActivity {
  readonly eventType: string;
  readonly state: InboxState;
  readonly count: number;
  readonly lastReceivedAt: IsoInstant | null;
  readonly lastCompletedAt: IsoInstant | null;
}

export interface FailureSample {
  readonly source: 'EVENT' | 'NOTIFICATION';
  readonly name: string;
  readonly state: string;
  readonly errorCode: string | null;
  readonly attempts: number;
  readonly at: IsoInstant;
}

export interface NotificationActivity {
  readonly sent: number;
  readonly pending: number;
  readonly failed: number;
  readonly lastSentAt: IsoInstant | null;
}

export interface AcceptanceActivity {
  readonly pending: number;
  readonly requested: number;
  readonly confirmed: number;
  readonly gapReported: number;
  readonly requestFailed: number;
  /** ADR 0023: rows an Editor must resolve (outcome unknown, or refused after dispatch). */
  readonly needsEditor: number;
  /** ADR 0023: rows currently claimed or dispatched. */
  readonly inFlight: number;
  readonly lastDecisionAt: IsoInstant | null;
}

export interface AutomationActivity {
  readonly events: readonly EventActivity[];
  readonly recentFailures: readonly FailureSample[];
  readonly notifications: NotificationActivity;
  readonly acceptances: AcceptanceActivity;
}

/** Read-only view of what the automations actually did (the Automation Center's evidence). */
export interface AutomationActivityReader {
  read(): Promise<AutomationActivity>;
}

/** Identity comes from the Forge invocation context, never from a request payload. */
export interface Caller {
  readonly accountId: string;
}

export type { EvaluationOutcome };
