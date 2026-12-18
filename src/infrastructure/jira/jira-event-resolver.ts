import type { EventResolver, Logger } from '../../application/ports';
import { asRecord, failureOf, withRetry } from './jira-gateway';
import type { JiraGateway, Sleep } from './jira-gateway';

const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const ID_RE = /^[1-9]\d{0,18}$/;

function idOf(v: unknown): string | null {
  return typeof v === 'string' && ID_RE.test(v) ? v : null;
}

/**
 * Read-only lookups the event worker needs to turn a Jira event into affected issues. Run as the
 * app. A failure is reported with the same vocabulary as the facts adapter; it never guesses.
 */
export function createJiraEventResolver(options: {
  readonly gateway: JiraGateway;
  readonly sleep: Sleep;
  readonly logger: Logger;
}): EventResolver {
  const { gateway, sleep, logger } = options;
  return {
    async parentOf(issueId) {
      if (!ID_RE.test(issueId)) return { ok: false, reason: 'FETCH_FAILED' };
      try {
        const r = await withRetry(() => gateway.getIssue('app', issueId, ['parent']), sleep);
        if (r.status < 200 || r.status >= 300) return { ok: false, reason: failureOf(r.status) };
        const body = asRecord(r.body);
        if (body === null) return { ok: false, reason: 'FETCH_FAILED' };
        // Jira leaves out `fields` entirely when the only requested field is empty, which is what an
        // issue with no parent looks like. That is "no parent", not a failed lookup.
        const parent = asRecord(body['fields'])?.['parent'];
        if (parent === null || parent === undefined) return { ok: true, parentId: null };
        const parentId = idOf(asRecord(parent)?.['id']);
        return parentId === null ? { ok: false, reason: 'FETCH_FAILED' } : { ok: true, parentId };
      } catch {
        logger.error('jira.parent_lookup_failed', { issueId });
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },

    async issuesWithVersion(versionId) {
      if (!ID_RE.test(versionId)) return { ok: false, reason: 'FETCH_FAILED' };
      const ids = new Set<string>();
      try {
        let token: string | undefined;
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const current = token;
          const r = await withRetry(
            () =>
              gateway.searchIssues('app', {
                // the id is validated numeric above, so it cannot change the query's structure
                jql: `fixVersion = ${versionId}`,
                fields: ['parent'],
                maxResults: PAGE_SIZE,
                ...(current === undefined ? {} : { nextPageToken: current }),
              }),
            sleep,
          );
          if (r.status < 200 || r.status >= 300) return { ok: false, reason: failureOf(r.status) };
          const body = asRecord(r.body);
          const issues = body?.['issues'];
          if (!Array.isArray(issues)) return { ok: false, reason: 'FETCH_FAILED' };
          for (const entry of issues) {
            const record = asRecord(entry);
            const id = idOf(record?.['id']);
            if (id === null) return { ok: false, reason: 'FETCH_FAILED' };
            ids.add(id);
            // a child carrying the version moves its epic's forecast too
            const parentId = idOf(asRecord(asRecord(record?.['fields'])?.['parent'])?.['id']);
            if (parentId !== null) ids.add(parentId);
          }
          const next = body?.['nextPageToken'];
          if (body?.['isLast'] === true || typeof next !== 'string' || next.length === 0) {
            return { ok: true, issueIds: [...ids], truncated: false };
          }
          token = next;
        }
        return { ok: true, issueIds: [...ids], truncated: true };
      } catch {
        logger.error('jira.version_lookup_failed', { versionId });
        return { ok: false, reason: 'FETCH_FAILED' };
      }
    },
  };
}
