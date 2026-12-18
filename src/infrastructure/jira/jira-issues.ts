import type {
  DiscoveredIssue,
  IssueDirectory,
  IssuePropertyWriter,
  IssueSearch,
  IssueSummary,
  KeptIssueProperty,
  Logger,
  ProjectDirectory,
} from '../../application/ports';
import { asRecord, failureOf, withRetry } from './jira-gateway';
import type { JiraGateway, Sleep } from './jira-gateway';

/** The entity property Kept maintains; JQL aliases are declared in the manifest (jira:entityProperty). */
export const KEPT_PROPERTY_KEY = 'kept-commitments';

/** The exact JSON stored under the property: small, ARR-free, and what the JQL aliases index. */
export function toPropertyValue(value: KeptIssueProperty): {
  active: number;
  due: string | null;
  status: string | null;
} {
  return { active: value.activeCount, due: value.earliestDueDate, status: value.worstStatus };
}

function text(record: Record<string, unknown> | null, key: string): string | null {
  const v = record?.[key];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/**
 * Resolves and searches issues AS THE INVOKING USER, so Jira's own permissions decide what may be
 * linked. The directory refuses to answer for any account other than the invoker (fail closed).
 */
export function createJiraIssueDirectory(options: {
  readonly gateway: JiraGateway;
  readonly invokerAccountId: string;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): IssueDirectory & IssueSearch {
  const { gateway, sleep, logger } = options;
  return {
    async resolve(asAccountId, issueKey) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      try {
        const response = await withRetry(
          () => gateway.getIssue('user', issueKey, ['summary']),
          sleep,
        );
        if (response.status === 404) return { ok: false, reason: 'NOT_FOUND' };
        if (response.status === 401 || response.status === 403) {
          return { ok: false, reason: 'PERMISSION_DENIED' };
        }
        const body = asRecord(response.body);
        const id = text(body, 'id');
        const key = text(body, 'key');
        if (response.status !== 200 || id === null || key === null) {
          return { ok: false, reason: 'FETCH_FAILED' };
        }
        return { ok: true, issueId: id, issueKey: key };
      } catch {
        logger.error('jira.resolve_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },

    async discover(asAccountId, jql, extraFields, limit) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      const extras = extraFields.filter((f) => CUSTOM_FIELD_RE.test(f));
      try {
        const response = await withRetry(
          () =>
            gateway.searchIssues('user', {
              jql,
              fields: [...SUMMARY_FIELDS, 'labels', 'updated', ...extras],
              maxResults: Math.min(Math.max(limit, 1), 50),
            }),
          sleep,
        );
        // Jira answers 400 to JQL it cannot run (bad syntax, an unknown or hidden field).
        if (response.status === 400) return { ok: false, reason: 'INVALID_QUERY' };
        // Still throttled after the retries: say so, so the inbox can ask the user to wait.
        if (response.status === 429) return { ok: false, reason: 'RATE_LIMITED' };
        if (response.status < 200 || response.status >= 300) {
          const reason = failureOf(response.status);
          return { ok: false, reason: reason === 'NOT_FOUND' ? 'FETCH_FAILED' : reason };
        }
        const body = asRecord(response.body);
        const issues = body?.['issues'];
        if (!Array.isArray(issues)) return { ok: false, reason: 'FETCH_FAILED' };
        const found: DiscoveredIssue[] = [];
        for (const entry of issues) {
          const record = asRecord(entry);
          const summary = summaryOf(record);
          if (summary === null) continue;
          const fields = asRecord(record?.['fields']);
          const labels = fields?.['labels'];
          found.push({
            ...summary,
            labels: Array.isArray(labels)
              ? labels.filter((l): l is string => typeof l === 'string').slice(0, 50)
              : [],
            updatedAt: text(fields, 'updated'),
            extra: Object.fromEntries(extras.map((f) => [f, fields?.[f] ?? null])),
          });
        }
        const more =
          body?.['isLast'] === false ||
          (typeof body?.['nextPageToken'] === 'string' && body['nextPageToken'] !== '');
        return { ok: true, issues: found, more };
      } catch {
        logger.error('jira.discovery_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },

    async search(asAccountId, query, limit, projectKey = null) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      if (projectKey !== null && !PROJECT_KEY_RE.test(projectKey)) {
        return { ok: false, reason: 'FETCH_FAILED' };
      }
      try {
        const response = await withRetry(
          () =>
            gateway.searchIssues('user', {
              jql: buildSearchJql(query, projectKey),
              fields: [...SUMMARY_FIELDS],
              maxResults: Math.min(Math.max(limit, 1), 25),
            }),
          sleep,
        );
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, reason: failureOf(response.status) };
        }
        const issues = asRecord(response.body)?.['issues'];
        if (!Array.isArray(issues)) return { ok: false, reason: 'FETCH_FAILED' };
        const found: IssueSummary[] = [];
        for (const entry of issues) {
          const summary = summaryOf(asRecord(entry));
          if (summary !== null) found.push(summary);
        }
        return { ok: true, issues: found };
      } catch {
        logger.error('jira.search_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },
  };
}

const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const CUSTOM_FIELD_RE = /^customfield_\d{1,9}$/;

const SUMMARY_FIELDS = [
  'summary',
  'issuetype',
  'status',
  'project',
  'assignee',
  'duedate',
  'fixVersions',
  'parent',
] as const;

function summaryOf(record: Record<string, unknown> | null): IssueSummary | null {
  const fields = asRecord(record?.['fields']);
  const issueId = text(record, 'id');
  const issueKey = text(record, 'key');
  if (issueId === null || issueKey === null) return null;
  return {
    issueId,
    issueKey,
    summary: text(fields, 'summary') ?? issueKey,
    issueType: text(asRecord(fields?.['issuetype']), 'name') ?? 'Issue',
    statusName: text(asRecord(fields?.['status']), 'name') ?? 'Unknown',
    projectKey: text(asRecord(fields?.['project']), 'key') ?? '',
    assigneeName: text(asRecord(fields?.['assignee']), 'displayName'),
    dueDate: dateText(fields?.['duedate']),
    fixVersions: versionsOf(fields?.['fixVersions']),
    parentKey: text(asRecord(fields?.['parent']), 'key'),
  };
}
/** A Jira project key: validated before it is ever placed in JQL. */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,49}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateText(value: unknown): string | null {
  return typeof value === 'string' && DATE_RE.test(value) ? value : null;
}

function versionsOf(value: unknown): IssueSummary['fixVersions'] {
  if (!Array.isArray(value)) return [];
  const out: { name: string; releaseDate: string | null }[] = [];
  for (const entry of value.slice(0, 10)) {
    const record = asRecord(entry);
    const name = text(record, 'name');
    if (name !== null) out.push({ name, releaseDate: dateText(record?.['releaseDate']) });
  }
  return out;
}

/**
 * User text is never concatenated into JQL as-is: a key becomes an exact key match, anything else a
 * quoted text search with backslash and quote escaped. Control characters are dropped.
 */
export function buildSearchJql(query: string, projectKey: string | null = null): string {
  const trimmed = query.trim().slice(0, 100);
  const scope =
    projectKey !== null && PROJECT_KEY_RE.test(projectKey) ? `project = "${projectKey}"` : null;
  if (KEY_RE.test(trimmed)) {
    const byKey = `key = "${trimmed.toUpperCase()}"`;
    return scope === null ? byKey : `${scope} AND ${byKey}`;
  }
  if (trimmed === '') return `${scope ?? 'created >= -3650d'} ORDER BY updated DESC`;
  // eslint-disable-next-line no-control-regex
  const cleaned = trimmed.replace(/[\u0000-\u001f]/g, ' ').replace(/(["\\])/g, '\\$1');
  const text = `summary ~ "${cleaned}"`;
  return `${scope === null ? text : `${scope} AND ${text}`} ORDER BY updated DESC`;
}

/** Lists browsable projects as the invoking user (Jira applies Browse Projects permission). */
export function createJiraProjectDirectory(options: {
  readonly gateway: JiraGateway;
  readonly invokerAccountId: string;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): ProjectDirectory {
  const { gateway, sleep, logger } = options;
  return {
    async list(asAccountId, query, limit) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      try {
        const response = await withRetry(
          () =>
            gateway.searchProjects('user', {
              query: query.trim().slice(0, 100),
              startAt: 0,
              maxResults: Math.min(Math.max(limit, 1), 50),
            }),
          sleep,
        );
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, reason: failureOf(response.status) };
        }
        const values = asRecord(response.body)?.['values'];
        if (!Array.isArray(values)) return { ok: false, reason: 'FETCH_FAILED' };
        const projects: { key: string; name: string }[] = [];
        for (const entry of values) {
          const record = asRecord(entry);
          const key = text(record, 'key');
          if (key === null || !PROJECT_KEY_RE.test(key)) continue;
          projects.push({ key, name: text(record, 'name') ?? key });
        }
        return { ok: true, projects };
      } catch {
        logger.error('jira.projects_failed', {});
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },
  };
}

/**
 * Maintains the derived `kept-commitments` property (the SQL ledger stays the source of truth).
 * Idempotent: PUT of the same value and DELETE of an absent property both end in the right state.
 */
export function createJiraPropertyWriter(options: {
  readonly gateway: JiraGateway;
  readonly sleep: Sleep;
}): IssuePropertyWriter {
  return {
    async write(issueId, value) {
      const response = await withRetry(
        () =>
          value === null
            ? options.gateway.deleteIssueProperty(issueId, KEPT_PROPERTY_KEY)
            : options.gateway.putIssueProperty(issueId, KEPT_PROPERTY_KEY, toPropertyValue(value)),
        options.sleep,
      );
      const cleared = value === null && response.status === 404; // nothing to remove: already clear
      if (cleared || (response.status >= 200 && response.status < 300)) return;
      throw new Error(`Issue property write failed: ${failureOf(response.status)}`);
    },
  };
}
