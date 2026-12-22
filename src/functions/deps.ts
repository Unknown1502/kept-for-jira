import { migrationRunner } from '@forge/sql';

import { createJiraAuthorizer } from '../infrastructure/jira/jira-authorizer';
import { createForgeJiraGateway } from '../infrastructure/jira/forge-jira-gateway';
import { createForgeJiraIdentity } from '../infrastructure/jira/forge-jira-identity';
import { createJiraEventResolver } from '../infrastructure/jira/jira-event-resolver';
import { createJiraOwnerNotifier } from '../infrastructure/jira/jira-notifier';
import { createForgeRecomputeQueue } from '../infrastructure/forge-queue';
import { createJiraDeliveryFacts } from '../infrastructure/jira/jira-delivery-facts';
import { createJiraIssueEvidence } from '../infrastructure/jira/jira-evidence';
import { createJiraReleaseDirectory } from '../infrastructure/jira/jira-releases';
import { realSleep } from '../infrastructure/jira/jira-gateway';
import {
  createJiraIssueDirectory,
  createJiraProjectDirectory,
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
import { SqlAutomationActivity } from '../infrastructure/forge-sql/automation-activity';
import { createSchemaReadiness } from '../infrastructure/forge-sql/schema-readiness';
import { createForgeSqlExecutor } from '../infrastructure/forge-sql/sql-executor';
import { createMarkerSource } from '../infrastructure/random-marker';
import type { SqlExecutor } from '../infrastructure/forge-sql/sql-executor';
import { createForgeJsmGateway } from '../infrastructure/jsm/forge-jsm-gateway';
import { createJsmAcceptanceGateway } from '../infrastructure/jsm/jsm-acceptance';
import { createJsmDirectory } from '../infrastructure/jsm/jsm-directory';
import { notConnectedIssues } from '../infrastructure/not-connected';
import { DEFAULT_TIME_ZONE, TIME_ZONE_KEY } from '../application/settings-service';
import type { Deps, LogFields, Logger } from '../application/ports';
import { isValidTimeZone, parseInstant, toDateOnlyInZone } from '../domain/shared/dates';
import type { DateOnly, IsoInstant } from '../domain/shared/dates';

/**
 * Keys that must never reach a log line, whatever a caller passes. Defence in depth. Account IDs are
 * personal data (ADR 0024): any key naming an account, actor or owner is dropped.
 */
const SENSITIVE_KEY =
  /arr|amount|email|note|text|title|description|token|secret|consequence|source|account|actor|owner/i;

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

export function nowInstant(): IsoInstant {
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
  const jsmGateway = createForgeJsmGateway();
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
    automation: new SqlAutomationActivity(executor),
    settings,
    facts: createJiraDeliveryFacts({
      gateway,
      now: nowInstant,
      timeZone,
      logger,
      sleep: realSleep,
    }),
    evidence: createJiraIssueEvidence({ gateway, timeZone, logger, sleep: realSleep }),
    releases:
      options.invokerAccountId === null
        ? { list: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }) }
        : createJiraReleaseDirectory({
            gateway,
            invokerAccountId: options.invokerAccountId,
            sleep: realSleep,
            logger,
          }),
    issues: directory ?? notConnectedIssues,
    issueSearch: directory ?? {
      discover: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
      search: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
    },
    projects:
      options.invokerAccountId === null
        ? { list: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }) }
        : createJiraProjectDirectory({
            gateway,
            invokerAccountId: options.invokerAccountId,
            sleep: realSleep,
            logger,
          }),
    notifier: createJiraOwnerNotifier({ gateway, sleep: realSleep, logger }),
    issueProperties: createJiraPropertyWriter({ gateway, sleep: realSleep }),
    jsm:
      options.invokerAccountId === null
        ? {
            listServiceDesks: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
            listRequestTypes: () => Promise.resolve({ ok: false, reason: 'FETCH_FAILED' }),
          }
        : createJsmDirectory({
            gateway: jsmGateway,
            invokerAccountId: options.invokerAccountId,
            sleep: realSleep,
            logger,
          }),
    acceptanceGateway: createJsmAcceptanceGateway({
      jsm: jsmGateway,
      jira: gateway,
      settings,
      sleep: realSleep,
      logger,
    }),
    markers: createMarkerSource(),
    schema: createSchemaReadiness(migrationRunner),
    queue: createForgeRecomputeQueue(),
    inbox: new SqlEventInbox(executor),
    propertySync: new SqlPropertySyncQueue(executor),
    eventResolver: createJiraEventResolver({ gateway, sleep: realSleep, logger }),
  };
}
