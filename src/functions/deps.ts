import { createJiraAuthorizer } from '../infrastructure/jira/jira-authorizer';
import { createForgeJiraGateway } from '../infrastructure/jira/forge-jira-gateway';
import { createForgeJiraIdentity } from '../infrastructure/jira/forge-jira-identity';
import { createJiraEventResolver } from '../infrastructure/jira/jira-event-resolver';
import { createJiraOwnerNotifier } from '../infrastructure/jira/jira-notifier';
import { createForgeRecomputeQueue } from '../infrastructure/forge-queue';
import { createJiraDeliveryFacts } from '../infrastructure/jira/jira-delivery-facts';
import { realSleep } from '../infrastructure/jira/jira-gateway';
import {
  createJiraIssueDirectory,
  createJiraPropertyWriter,
} from '../infrastructure/jira/jira-issues';
import { SqlCommitmentRepository } from '../infrastructure/forge-sql/commitment-repository';
import {
  SqlAcceptanceRepository,
  SqlAuditRepository,
  SqlEvaluationRepository,
  SqlEventInbox,
  SqlPropertySyncQueue,
  SqlLinkRepository,
  SqlNotificationLedger,
  SqlSettingsRepository,
} from '../infrastructure/forge-sql/ledger-repositories';
import { createForgeSqlExecutor } from '../infrastructure/forge-sql/sql-executor';
import type { SqlExecutor } from '../infrastructure/forge-sql/sql-executor';
import { notConnectedAcceptanceGateway, notConnectedIssues } from '../infrastructure/not-connected';
import { DEFAULT_TIME_ZONE, TIME_ZONE_KEY } from '../application/settings-service';
import type { Deps, LogFields, Logger } from '../application/ports';
import { isValidTimeZone, parseInstant, toDateOnlyInZone } from '../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';

/** Keys that must never reach a log line, whatever a caller passes. Defence in depth. */
const SENSITIVE_KEY =
  /arr|amount|email|note|text|title|description|token|secret|consequence|source/i;

function redact(fields: LogFields): LogFields {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !SENSITIVE_KEY.test(key)));
}

/** The only place structured logs are written (console is allowed in `functions/` only). */
export function createLogger(): Logger {
  const emit = (level: 'info' | 'warn' | 'error') => (event: string, fields: LogFields) => {
    console[level](JSON.stringify({ level, event, ...redact(fields) }));
  };
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}

function nowInstant(): IsoInstant {
  const parsed = parseInstant(new Date().toISOString());
  if (!parsed.ok) throw new Error('System clock produced an invalid instant.');
  return parsed.value;
}

function todayIn(timeZone: string): DateOnly {
  const day = toDateOnlyInZone(nowInstant(), timeZone);
  if (!day.ok) throw new Error('Could not derive the current date.');
  return day.value;
}

export interface DepsOptions {
  /** The platform-supplied identity of the invoking user; `null` for scheduled / system runs. */
  readonly invokerAccountId: string | null;
  readonly executor?: SqlExecutor;
}

/**
 * Composition root: wires real adapters to the ports. Built per invocation (cheap), because the
 * authorizer memoises per invocation and the calendar "today" depends on the stored time zone.
 */
export async function createDeps(options: DepsOptions): Promise<Deps> {
  const executor = options.executor ?? createForgeSqlExecutor();
  const logger = createLogger();
  const settings = new SqlSettingsRepository(executor);

  const stored = await settings.get(TIME_ZONE_KEY).catch(() => null);
  const timeZone = stored !== null && isValidTimeZone(stored) ? stored : DEFAULT_TIME_ZONE;

  const authorizer =
    options.invokerAccountId === null
      ? {
          // Scheduled/system runs have no user and therefore no editor or admin rights.
          isEditor: () => Promise.resolve(false),
          isJiraAdmin: () => Promise.resolve(false),
        }
      : createJiraAuthorizer({
          invokerAccountId: options.invokerAccountId,
          settings,
          jira: createForgeJiraIdentity(),
          logger,
        });

  const gateway = createForgeJiraGateway();
  // Scheduled and system runs have no invoking user, so they cannot resolve or search as one.
  const directory =
    options.invokerAccountId === null
      ? null
      : createJiraIssueDirectory({
          gateway,
          invokerAccountId: options.invokerAccountId,
          sleep: realSleep,
          logger,
        });

  return {
    clock: { now: nowInstant, today: () => todayIn(timeZone) },
    ids: () => crypto.randomUUID(),
    logger,
    authorizer,
    commitments: new SqlCommitmentRepository(executor),
    links: new SqlLinkRepository(executor),
    evaluations: new SqlEvaluationRepository(executor),
    audit: new SqlAuditRepository(executor),
    notifications: new SqlNotificationLedger(executor),
    acceptances: new SqlAcceptanceRepository(executor),
    settings,
    facts: createJiraDeliveryFacts({
      gateway,
      now: nowInstant,
      timeZone,
      logger,
      sleep: realSleep,
    }),
    issues: directory ?? notConnectedIssues,
    issueSearch: directory ?? {
      search: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
    },
    notifier: createJiraOwnerNotifier({ gateway, sleep: realSleep, logger }),
    issueProperties: createJiraPropertyWriter({ gateway, sleep: realSleep }),
    acceptanceGateway: notConnectedAcceptanceGateway,
    queue: createForgeRecomputeQueue(),
    inbox: new SqlEventInbox(executor),
    propertySync: new SqlPropertySyncQueue(executor),
    eventResolver: createJiraEventResolver({ gateway, sleep: realSleep, logger }),
  };
}
