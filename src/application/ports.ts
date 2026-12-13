import type { AuditEvent } from '../domain/audit/audit-event';
import type { Commitment, LifecycleState } from '../domain/commitments/commitment.entity';
import type { DeliveryFacts, EvaluationStatus, LinkRole } from '../domain/forecast/forecast.types';
import type { EvaluationOutcome } from '../domain/forecast/evaluation-outcome';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';
import type { IdGenerator } from '../domain/shared/ids';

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
  readonly includeSynthetic?: boolean;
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
  /** Every commitment (genuine or synthetic) holding this C-### reference. */
  listByReference(reference: string): Promise<readonly Commitment[]>;
  /**
   * Deletes the row only if it is flagged synthetic (the statement itself checks the flag, so a
   * genuine commitment can never be removed through it). True when a row was deleted.
   */
  deleteSynthetic(id: string): Promise<boolean>;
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

export type AcceptanceState =
  'PENDING_REQUEST' | 'REQUESTED' | 'CONFIRMED' | 'GAP_REPORTED' | 'REQUEST_FAILED';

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
}

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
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
}

/** Searches Jira *as the calling user* so only issues that user may see are offered for linking. */
export interface IssueSearch {
  search(
    asAccountId: string,
    query: string,
    limit: number,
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
  readonly kind: 'WORSENED' | 'UNVERIFIED' | 'RECOVERED';
  readonly customerName: string;
  /** Short handle (K-XXXXXXXX), never an ARR value. */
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

export interface AcceptanceGateway {
  /**
   * Creates the JSM request on behalf of the mapped customer and returns its reporter. Must be
   * idempotent on (commitmentId, deliveryCycle): if a request for that pair already exists it is
   * returned instead of creating a second one (a crash can follow creation, before we record it).
   */
  createRequest(
    input: AcceptanceRequestInput,
  ): Promise<{ requestKey: string; requestId: string; reporterAccountId: string }>;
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
  readonly issues: IssueDirectory;
  readonly issueSearch: IssueSearch;
  readonly notifier: OwnerNotifier;
  readonly issueProperties: IssuePropertyWriter;
  readonly acceptanceGateway: AcceptanceGateway;
  readonly queue: RecomputeQueue;
  readonly inbox: EventInbox;
  readonly propertySync: PropertySyncQueue;
  readonly eventResolver: EventResolver;
  /**
   * Set only by the local test/preview harness, whose Jira events are simulated, so the UI labels
   * them as such. Never set by the composition root. (The demo CLOCK is a stored setting that
   * applies to synthetic records only; see demo-clock.ts.)
   */
  readonly simulatedJira?: boolean;
}

/** Identity comes from the Forge invocation context, never from a request payload. */
export interface Caller {
  readonly accountId: string;
}

export type { EvaluationOutcome };
