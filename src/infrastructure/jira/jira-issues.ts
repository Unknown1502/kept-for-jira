import type {
  IssueDirectory,
  IssuePropertyWriter,
  IssueSearch,
  IssueSummary,
  KeptIssueProperty,
  Logger,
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

    async search(asAccountId, query, limit) {
      if (asAccountId !== options.invokerAccountId) return { ok: false, reason: 'FETCH_FAILED' };
      try {
        const response = await withRetry(
          () =>
            gateway.searchIssues('user', {
              jql: buildSearchJql(query),
              fields: ['summary', 'issuetype', 'status', 'project'],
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
          const record = asRecord(entry);
          const fields = asRecord(record?.['fields']);
          const issueId = text(record, 'id');
          const issueKey = text(record, 'key');
          if (issueId === null || issueKey === null) continue;
          found.push({
            issueId,
            issueKey,
            summary: text(fields, 'summary') ?? issueKey,
            issueType: text(asRecord(fields?.['issuetype']), 'name') ?? 'Issue',
            statusName: text(asRecord(fields?.['status']), 'name') ?? 'Unknown',
            projectKey: text(asRecord(fields?.['project']), 'key') ?? '',
          });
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

/**
 * User text is never concatenated into JQL as-is: a key becomes an exact key match, anything else a
 * quoted text search with backslash and quote escaped. Control characters are dropped.
 */
export function buildSearchJql(query: string): string {
  const trimmed = query.trim().slice(0, 100);
  if (KEY_RE.test(trimmed)) return `key = "${trimmed.toUpperCase()}"`;
  // eslint-disable-next-line no-control-regex
  const cleaned = trimmed.replace(/[\u0000-\u001f]/g, ' ').replace(/(["\\])/g, '\\$1');
  return `summary ~ "${cleaned}" ORDER BY updated DESC`;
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
